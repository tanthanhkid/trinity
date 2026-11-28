//! Cô lập giữa các tổ chức trên bảng chung (docs/multi-tenant.md): Row Level Security theo `app.org_id`, fail-closed khi
//! thiếu tổ chức, người dùng toàn cục thấy theo tư cách thành viên, mã KH/DL/CV theo tổ chức, định tuyến Page một tổ chức,
//! job liệt kê tổ chức, phiên ứng dụng không bỏ qua RLS, chép schema `c_N` cũ sang bảng chung.
//!
//! Mỗi ca tạo một DB trống riêng (đủ migration) rồi xoá:
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/trinity_<tên> cargo test -p trinity-db --test org_isolation -- --ignored`

use sqlx::{AssertSqlSafe, PgConnection};
use trinity_db::migrate;
use trinity_db::platform::{Platform, RouteKind};
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::{TestDatabase, exec};
use trinity_db::{Db, DbConfig, DbError, OrgRef};

fn input(email: &str, name: &str) -> ProvisionInput {
    ProvisionInput {
        company_name: name.to_owned(),
        admin_email: email.to_owned(),
        admin_password: "mat-khau-thu-123".to_owned(),
        admin_name: format!("Chủ {name}"),
    }
}

struct Two {
    t: TestDatabase,
    db: Db,
    platform: Platform,
    a: OrgRef,
    b: OrgRef,
    owner_a: i32,
    owner_b: i32,
}

async fn two(tag: &str) -> Two {
    let t = TestDatabase::new(tag).await;
    let db = t.db(8);
    let platform = Platform::new(&db);
    let ra = provision_company(&db, &platform, &input("a@org.test", "Tổ chức A"))
        .await
        .unwrap();
    let rb = provision_company(&db, &platform, &input("b@org.test", "Tổ chức B"))
        .await
        .unwrap();
    Two {
        t,
        db,
        platform,
        a: ra.company,
        b: rb.company,
        owner_a: ra.admin_user_id,
        owner_b: rb.admin_user_id,
    }
}

async fn scalar<T>(c: &mut PgConnection, sql: &str) -> T
where
    T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
{
    sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut *c)
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"))
}

async fn try_sql(c: &mut PgConnection, sql: &str) -> Result<u64, sqlx::Error> {
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
        .execute(&mut *c)
        .await
        .map(|r| r.rows_affected())
}

const CONTACT: &str = "INSERT INTO contacts (phone, full_name, updated_at) VALUES ('0901000001', 'Khách trùng', now())";

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn rls_moi_to_chuc_chi_thay_dong_cua_minh() {
    let e = two("orgrls").await;
    let ta = e.db.tenant(e.a).await.unwrap();
    let tb = e.db.tenant(e.b).await.unwrap();
    // Cùng một khách (cùng SĐT, cùng tên) ở hai tổ chức; INSERT không ghi org_id nhận tổ chức của phiên.
    let id_a: i32 = {
        let mut c = ta.acquire().await.unwrap();
        exec(&mut c, CONTACT).await;
        scalar(&mut c, "SELECT id FROM contacts WHERE phone = '0901000001'").await
    };
    let id_b: i32 = {
        let mut c = tb.acquire().await.unwrap();
        exec(&mut c, CONTACT).await;
        scalar(&mut c, "SELECT id FROM contacts WHERE phone = '0901000001'").await
    };
    assert_ne!(id_a, id_b);
    let mut ca = ta.acquire().await.unwrap();
    let mut cb = tb.acquire().await.unwrap();
    // Truy vấn không có WHERE org_id vẫn chỉ thấy tổ chức mình.
    assert_eq!(scalar::<i64>(&mut ca, "SELECT count(*) FROM contacts").await, 1);
    assert_eq!(scalar::<i64>(&mut cb, "SELECT count(*) FROM contacts").await, 1);
    assert_eq!(
        scalar::<i64>(&mut ca, &format!("SELECT org_id FROM contacts WHERE id = {id_a}")).await,
        i64::from(e.a.id())
    );
    // Mã KH theo tổ chức: cả hai đều là khách đầu tiên của mình.
    assert_eq!(scalar::<String>(&mut ca, "SELECT code FROM contacts").await, "KH001");
    assert_eq!(scalar::<String>(&mut cb, "SELECT code FROM contacts").await, "KH001");
    // Đoán id của tổ chức kia: không đọc, không sửa, không xoá được.
    assert_eq!(
        scalar::<i64>(&mut cb, &format!("SELECT count(*) FROM contacts WHERE id = {id_a}")).await,
        0
    );
    assert_eq!(
        try_sql(
            &mut cb,
            &format!("UPDATE contacts SET full_name = 'x' WHERE id = {id_a}")
        )
        .await
        .unwrap(),
        0
    );
    assert_eq!(
        try_sql(&mut cb, &format!("DELETE FROM contacts WHERE id = {id_a}"))
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        scalar::<String>(&mut ca, "SELECT full_name FROM contacts").await,
        "Khách trùng"
    );
    // Ghi thẳng org_id của tổ chức khác: RLS từ chối.
    let forged = format!(
        "INSERT INTO settings (org_id, key, value, updated_at) VALUES ({}, 'x', 'y', now())",
        e.a.id()
    );
    assert!(try_sql(&mut cb, &forged).await.is_err());
    // Chuyển dòng của mình sang tổ chức khác cũng bị chặn (WITH CHECK).
    assert!(
        try_sql(
            &mut cb,
            &format!("UPDATE contacts SET org_id = {} WHERE id = {id_b}", e.a.id())
        )
        .await
        .is_err()
    );
    // Khoá cài đặt trùng nhau giữa hai tổ chức được (khoá chính (org_id, key)).
    assert_eq!(
        scalar::<String>(&mut ca, "SELECT value FROM settings WHERE key = 'company_name'").await,
        "Tổ chức A"
    );
    assert_eq!(
        scalar::<String>(&mut cb, "SELECT value FROM settings WHERE key = 'company_name'").await,
        "Tổ chức B"
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn thieu_to_chuc_thi_loi_fail_closed() {
    let e = two("orgfail").await;
    // Kết nối của pool ứng dụng chưa gắn tổ chức: bảng nghiệp vụ lỗi, không trả rỗng lặng lẽ.
    let mut raw = e.db.raw_pool().acquire().await.unwrap();
    assert!(try_sql(&mut raw, "SELECT count(*) FROM contacts").await.is_err());
    assert!(try_sql(&mut raw, CONTACT).await.is_err());
    drop(raw);
    // Kết nối vừa dùng cho tổ chức A trả về pool rồi lấy lại: `RESET ALL` đã xoá tổ chức.
    {
        let mut c = e.db.tenant(e.a).await.unwrap().acquire().await.unwrap();
        exec(&mut c, CONTACT).await;
    }
    for _ in 0..8 {
        let mut raw = e.db.raw_pool().acquire().await.unwrap();
        assert!(try_sql(&mut raw, "SELECT count(*) FROM contacts").await.is_err());
        let who: String = scalar(&mut raw, "SELECT current_user::text").await;
        assert_eq!(who, "trinity_app", "phiên ứng dụng luôn chạy bằng role ứng dụng");
    }
    // Kết nối platform: đọc được bảng toàn cục của mọi tổ chức, bảng nghiệp vụ vẫn lỗi.
    let mut p = e.db.platform().acquire().await.unwrap();
    assert_eq!(scalar::<i64>(&mut p, "SELECT count(*) FROM orgs").await, 3);
    assert!(try_sql(&mut p, "SELECT count(*) FROM contacts").await.is_err());
    // Phiên ứng dụng không gắn gì: bảng toàn cục cũng rỗng (không lộ tổ chức/thành viên).
    let mut raw = e.db.raw_pool().acquire().await.unwrap();
    assert_eq!(scalar::<i64>(&mut raw, "SELECT count(*) FROM orgs").await, 0);
    assert_eq!(scalar::<i64>(&mut raw, "SELECT count(*) FROM org_members").await, 0);
    assert_eq!(scalar::<i64>(&mut raw, "SELECT count(*) FROM users").await, 0);
    // Role ứng dụng không TRUNCATE được (TRUNCATE bỏ qua RLS).
    let mut ca = e.db.tenant(e.a).await.unwrap().acquire().await.unwrap();
    assert!(try_sql(&mut ca, "TRUNCATE contacts").await.is_err());
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn nguoi_dung_thay_theo_thanh_vien_va_nhieu_to_chuc() {
    let e = two("orguser").await;
    let mut ca = e.db.tenant(e.a).await.unwrap().acquire().await.unwrap();
    let mut cb = e.db.tenant(e.b).await.unwrap().acquire().await.unwrap();
    // Mỗi tổ chức chỉ thấy người của mình.
    assert_eq!(
        scalar::<String>(&mut ca, "SELECT string_agg(email, ',' ORDER BY id) FROM users").await,
        "a@org.test"
    );
    assert_eq!(
        scalar::<String>(&mut cb, "SELECT string_agg(email, ',' ORDER BY id) FROM users").await,
        "b@org.test"
    );
    assert_eq!(
        scalar::<i64>(&mut cb, &format!("SELECT count(*) FROM users WHERE id = {}", e.owner_a)).await,
        0
    );
    // Người dùng tạo trong tổ chức A (INSERT … RETURNING) thành thành viên A, tổ chức B không thấy.
    let nv: i32 = scalar(
        &mut ca,
        "INSERT INTO users (email, password_hash, full_name, updated_at) VALUES ('nv@org.test', 'x', 'NV', now()) RETURNING id",
    )
    .await;
    assert_eq!(
        scalar::<String>(&mut ca, &format!("SELECT role FROM org_members WHERE user_id = {nv}")).await,
        "member"
    );
    assert_eq!(
        scalar::<i64>(&mut cb, &format!("SELECT count(*) FROM users WHERE id = {nv}")).await,
        0
    );
    // Email là duy nhất toàn hệ thống.
    assert!(
        try_sql(
            &mut cb,
            "INSERT INTO users (email, password_hash, full_name, updated_at) VALUES ('nv@org.test', 'x', 'NV', now())"
        )
        .await
        .is_err()
    );
    // B không tự thêm người của A vào thành viên của A, không đổi vai trò ở A.
    assert!(
        try_sql(
            &mut cb,
            &format!(
                "INSERT INTO org_members (org_id, user_id) VALUES ({}, {})",
                e.a.id(),
                e.owner_b
            )
        )
        .await
        .is_err()
    );
    assert_eq!(
        try_sql(
            &mut cb,
            &format!("UPDATE org_members SET role = 'admin' WHERE user_id = {nv}")
        )
        .await
        .unwrap(),
        0
    );
    // Một người thuộc hai tổ chức (thêm bằng kết nối platform như luồng mời sau này): thấy ở cả hai, đăng nhập vào tổ chức
    // dùng gần nhất.
    {
        let mut p = e.db.platform().acquire().await.unwrap();
        exec(
            &mut p,
            &format!(
                "INSERT INTO org_members (org_id, user_id, role) VALUES ({}, {nv}, 'member')",
                e.b.id()
            ),
        )
        .await;
    }
    assert_eq!(
        scalar::<i64>(&mut cb, &format!("SELECT count(*) FROM users WHERE id = {nv}")).await,
        1
    );
    let m = e.platform.memberships(nv).await.unwrap();
    assert_eq!(m.len(), 2);
    e.platform.touch_membership(e.b, nv).await.unwrap();
    assert_eq!(e.platform.default_org_for_user(nv).await.unwrap(), Some(e.b));
    e.platform.touch_membership(e.a, nv).await.unwrap();
    assert_eq!(
        e.platform.company_for_email("NV@org.test").await.unwrap(),
        Some(e.a.id())
    );
    assert_eq!(e.platform.company_for_email("la@org.test").await.unwrap(), None);
    // Chủ sở hữu: đúng một người mỗi tổ chức.
    let mut p = e.db.platform().acquire().await.unwrap();
    assert!(
        try_sql(
            &mut p,
            &format!(
                "UPDATE org_members SET role = 'owner' WHERE org_id = {} AND user_id = {nv}",
                e.a.id()
            )
        )
        .await
        .is_err()
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn page_mot_to_chuc_va_dinh_tuyen() {
    let e = two("orgroute").await;
    let page = "INSERT INTO facebook_pages (page_id, name, token_enc, default_assignee_id, contact_source_id, connected_by)
                SELECT 'p-1', 'Trang', 'enc', u, s, u FROM (SELECT min(id) AS u FROM users) a, (SELECT min(id) AS s FROM setting_options) b";
    let mut ca = e.db.tenant(e.a).await.unwrap().acquire().await.unwrap();
    exec(&mut ca, page).await;
    assert_eq!(
        e.platform
            .company_for_route(RouteKind::FacebookPage, "p-1")
            .await
            .unwrap(),
        Some(e.a.id())
    );
    let mut cb = e.db.tenant(e.b).await.unwrap().acquire().await.unwrap();
    let err = try_sql(&mut cb, page).await.unwrap_err();
    assert!(
        trinity_db::platform::conflict_from_trigger(&err).is_some() || err.to_string().contains("duplicate"),
        "{err}"
    );
    assert!(
        e.platform
            .assert_route_available(RouteKind::FacebookPage, "p-1", e.b)
            .await
            .is_err()
    );
    // Ngắt kết nối thì nhả mã.
    exec(&mut ca, "DELETE FROM facebook_pages WHERE page_id = 'p-1'").await;
    assert_eq!(
        e.platform
            .company_for_route(RouteKind::FacebookPage, "p-1")
            .await
            .unwrap(),
        None
    );
    exec(&mut cb, page).await;
    assert_eq!(
        e.platform
            .company_for_route(RouteKind::FacebookPage, "p-1")
            .await
            .unwrap(),
        Some(e.b.id())
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn job_liet_ke_to_chuc_dang_hoat_dong_va_cong() {
    let e = two("orgjobs").await;
    let ids: Vec<i32> = e
        .platform
        .list_active_companies()
        .await
        .unwrap()
        .iter()
        .map(OrgRef::id)
        .collect();
    assert_eq!(ids, vec![1, e.a.id(), e.b.id()]);
    let mut o = e.t.owner().await;
    exec(
        &mut o,
        &format!("UPDATE orgs SET status = 'suspended' WHERE id = {}", e.b.id()),
    )
    .await;
    e.platform.forget_company(None);
    let ids: Vec<i32> = e
        .platform
        .list_active_companies()
        .await
        .unwrap()
        .iter()
        .map(OrgRef::id)
        .collect();
    assert_eq!(ids, vec![1, e.a.id()]);
    // Cổng `Db::tenant`: tổ chức bị treo hoặc không có ⇒ lỗi (một `Db` mới để không dùng kết quả cổng đã nhớ).
    let db2 = e.t.db(2);
    assert!(matches!(db2.tenant(e.b).await, Err(DbError::CompanyInactive { .. })));
    assert!(matches!(
        db2.tenant(OrgRef::new(9999).unwrap()).await,
        Err(DbError::UnknownCompany(9999))
    ));
    // Mỗi tổ chức chạy job bằng kết nối của chính nó: đếm khách theo tổ chức.
    for org in [OrgRef::DEFAULT, e.a] {
        let mut c = e.db.tenant(org).await.unwrap().acquire().await.unwrap();
        exec(&mut c, CONTACT).await;
        assert_eq!(scalar::<i64>(&mut c, "SELECT count(*) FROM contacts").await, 1);
    }
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn phien_ung_dung_khong_duoc_bo_qua_rls() {
    let t = TestDatabase::new("orgrole").await;
    // Role ứng dụng có, không superuser, không BYPASSRLS: `Db::connect` qua.
    let mut cfg = DbConfig::new(t.url.clone());
    cfg.pool_size = 1;
    let db = Db::connect(&cfg).await.unwrap();
    db.close().await;
    // Role không có ⇒ từ chối, báo chạy `trinity migrate`.
    let mut bad = DbConfig::new(t.url.clone());
    bad.app_role = Some("trinity_khong_co_role".to_owned());
    assert!(matches!(Db::connect(&bad).await, Err(DbError::AppRoleMissing(_))));
    // Không đặt role ứng dụng mà người dùng trong URL là superuser (như CI) ⇒ từ chối.
    let mut o = t.owner().await;
    let superuser: bool = scalar(&mut o, "SELECT rolsuper FROM pg_roles WHERE rolname = current_user").await;
    if superuser {
        let mut none = DbConfig::new(t.url.clone());
        none.app_role = None;
        assert!(matches!(Db::connect(&none).await, Err(DbError::RlsBypassed(_))));
    }
    // Mọi bảng `public` (trừ danh sách toàn cục) có org_id + RLS bật và ép.
    let missing: Vec<String> = sqlx::query_scalar(
        "SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND c.relname NOT IN ('_prisma_migrations', 'user_identities', 'login_challenges', 'oauth_clients')
            AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
          ORDER BY 1",
    )
    .fetch_all(&mut o)
    .await
    .unwrap();
    assert!(missing.is_empty(), "bảng chưa có RLS: {missing:?}");
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn chep_schema_cong_ty_cu_sang_bang_chung() {
    let t = TestDatabase::new("orglegacy").await;
    let mut o = t.owner().await;
    // Dựng schema `c_7` như bản mỗi công ty một schema (migration tới 0034).
    let old: Vec<_> = migrate::embedded_migrations()
        .into_iter()
        .filter(|m| m.name.as_str() <= migrate::LAST_SCHEMA_PER_COMPANY_MIGRATION)
        .collect();
    migrate::deploy_with_retry(&mut o, "c_7", &old, 1, std::time::Duration::ZERO)
        .await
        .unwrap();
    exec(
        &mut o,
        "SET search_path TO c_7;
         INSERT INTO roles (name, is_system, updated_at) VALUES ('Quản trị', true, now());
         INSERT INTO users (email, password_hash, full_name, updated_at) VALUES ('chu@c7.test', 'x', 'Chủ C7', now()),
                                                                               ('nv@c7.test', 'x', 'NV C7', now());
         INSERT INTO user_roles (user_id, role_id) VALUES (1, 1);
         INSERT INTO settings (key, value, updated_at) VALUES ('company_name', 'Công ty Bảy', now());
         INSERT INTO contacts (phone, full_name, assigned_to, created_by_id, updated_at) VALUES ('0907000001', 'Khách C7', 2, 1, now());
         INSERT INTO deals (title, contact_id, assigned_to, created_by, updated_at)
           SELECT 'Cơ hội C7', id, 2, 1, now() FROM contacts;
         SET search_path TO public;",
    )
    .await;
    // Tổ chức 1 đã có một khách (id trùng với khách của c_7).
    let mut c1 = t.org_conn(OrgRef::DEFAULT).await;
    exec(&mut c1, CONTACT).await;
    let done = migrate::import_legacy_schemas(&mut o).await.unwrap();
    assert_eq!(done.len(), 1);
    assert_eq!((done[0].schema.as_str(), done[0].org_id), ("c_7", 7));
    let gone: bool = scalar(&mut o, "SELECT to_regnamespace('c_7') IS NULL").await;
    let kept: bool = scalar(&mut o, "SELECT to_regnamespace('legacy_c_7') IS NOT NULL").await;
    assert!(gone && kept, "schema cũ đổi tên, không xoá");
    let mut c7 = t.org_conn(OrgRef::new(7).unwrap()).await;
    assert_eq!(scalar::<String>(&mut c7, "SELECT name FROM orgs").await, "Công ty Bảy");
    assert_eq!(scalar::<i64>(&mut c7, "SELECT count(*) FROM contacts").await, 1);
    // Khoá ngoại đổi theo id mới: cơ hội trỏ đúng khách, khách trỏ đúng người.
    assert_eq!(
        scalar::<String>(
            &mut c7,
            "SELECT u.email FROM deals d JOIN contacts c ON c.id = d.contact_id JOIN users u ON u.id = c.assigned_to"
        )
        .await,
        "nv@c7.test"
    );
    assert_eq!(
        scalar::<String>(
            &mut c7,
            "SELECT string_agg(m.role, ',' ORDER BY u.email) FROM org_members m JOIN users u ON u.id = m.user_id"
        )
        .await,
        "owner,member"
    );
    // Tổ chức 1 không thấy gì của tổ chức 7; chạy lại không chép lần nữa.
    assert_eq!(scalar::<i64>(&mut c1, "SELECT count(*) FROM contacts").await, 1);
    assert!(migrate::import_legacy_schemas(&mut o).await.unwrap().is_empty());
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn ma_ngoai_cua_kenh_va_cau_hinh_pos_theo_to_chuc() {
    let e = two("orgchan").await;
    // Hai tổ chức nối cùng một tài khoản mạng xã hội, cùng PSID của một Page, cùng người dùng Zalo, cùng mid: mỗi bên một
    // dòng, upsert (ON CONFLICT theo khoá có org_id) không đụng dòng vô hình của bên kia.
    let upserts = [
        "INSERT INTO social_accounts (network, external_id, name, access_token_enc, connected_by)
           SELECT 'facebook', 'fb-1', 'Kênh', 'enc', min(id) FROM users
         ON CONFLICT (org_id, network, external_id) DO UPDATE SET name = EXCLUDED.name",
        "INSERT INTO facebook_conversations (page_id, psid) VALUES ('p-9', 'psid-1')
         ON CONFLICT (org_id, page_id, psid) DO UPDATE SET page_id = facebook_conversations.page_id",
        "INSERT INTO facebook_messages (conversation_id, mid, direction)
           SELECT id, 'mid-1', 'in' FROM facebook_conversations WHERE psid = 'psid-1'
         ON CONFLICT (org_id, mid) DO NOTHING",
        "INSERT INTO zalo_oa_threads (oa_id, zalo_user_id, updated_at) VALUES ('oa-1', 'zu-1', now())
         ON CONFLICT (org_id, oa_id, zalo_user_id) DO UPDATE SET oa_id = zalo_oa_threads.oa_id",
    ];
    for org in [e.a, e.b] {
        let mut c = e.db.tenant(org).await.unwrap().acquire().await.unwrap();
        for _ in 0..2 {
            for sql in upserts {
                try_sql(&mut c, sql).await.unwrap_or_else(|err| panic!("{sql}: {err}"));
            }
        }
        for t in [
            "social_accounts",
            "facebook_conversations",
            "facebook_messages",
            "zalo_oa_threads",
        ] {
            assert_eq!(
                scalar::<i64>(&mut c, &format!("SELECT count(*) FROM {t}")).await,
                1,
                "{t}"
            );
        }
    }
    // Cấu hình quán POS: một dòng mỗi tổ chức (không còn dòng id = 1 dùng chung).
    for (org, name) in [(e.a, "Quán A"), (e.b, "Quán B")] {
        let mut c = e.db.tenant(org).await.unwrap().acquire().await.unwrap();
        exec(
            &mut c,
            "INSERT INTO pos_settings (id) VALUES (1) ON CONFLICT (org_id) DO NOTHING",
        )
        .await;
        exec(&mut c, &format!("UPDATE pos_settings SET store_name = '{name}'")).await;
    }
    for (org, name) in [(e.a, "Quán A"), (e.b, "Quán B")] {
        let mut c = e.db.tenant(org).await.unwrap().acquire().await.unwrap();
        assert_eq!(
            scalar::<String>(&mut c, "SELECT store_name FROM pos_settings").await,
            name
        );
    }
}
