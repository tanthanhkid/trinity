//! Gói dịch vụ trên Postgres thật (docs/goi-dich-vu.md): trần số công ty và số khách hàng theo gói của chủ sở hữu, gói bị
//! tắt rơi về Free, dòng gói của người đăng ký mới, bù dòng enterprise cho người đã có khi migrate, RLS của `user_plans`.
//!
//! Mỗi ca tạo một DB trống riêng rồi xoá:
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p trinity-db --test plans_pg -- --ignored`

use trinity_db::plans::{self, LimitKind, Plan};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionError, ProvisionInput, create_org, provision_company};
use trinity_db::testing::{TestDatabase, exec};
use trinity_db::{Db, OrgRef};

fn input(email: &str, name: &str) -> ProvisionInput {
    ProvisionInput {
        company_name: name.to_owned(),
        admin_email: email.to_owned(),
        admin_password: "mat-khau-thu-123".to_owned(),
        admin_name: format!("Chủ {name}"),
    }
}

struct Env {
    t: TestDatabase,
    db: Db,
    platform: Platform,
}

async fn env(tag: &str) -> Env {
    // Giới hạn gói mặc định TẮT (bản tự cài): các ca ở tệp này kiểm hành vi KHI BẬT (ca khi tắt ở `plans_off_pg.rs`).
    plans::set_limits_enabled(true);
    let t = TestDatabase::new(tag).await;
    let db = t.db(8);
    let platform = Platform::new(&db);
    Env { t, db, platform }
}

async fn them_khach(t: &TestDatabase, org: OrgRef, n: usize) {
    let mut c = t.org_conn(org).await;
    for i in 0..n {
        sqlx::query("INSERT INTO contacts (phone, full_name, updated_at) VALUES ($1, 'Khách thử', now())")
            .bind(format!("09{i:08}"))
            .execute(&mut c)
            .await
            .unwrap();
    }
}

async fn dat_goi(e: &Env, email: &str, plan: Plan, enabled: bool) {
    let mut c = e.db.platform().acquire().await.unwrap();
    plans::set_plan(&mut c, email, plan, enabled, "test").await.unwrap();
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn nguoi_dang_ky_moi_co_goi_free_va_chi_mot_cong_ty() {
    let e = env("plan_free").await;
    let r = provision_company(&e.db, &e.platform, &input("Moi@Plan.Test", "Công ty một"))
        .await
        .unwrap();
    let mut c = e.db.platform().acquire().await.unwrap();
    let st = plans::plan_of_email(&mut c, "moi@plan.test").await.unwrap();
    assert_eq!((st.plan, st.enabled), (Plan::Free, true));
    let row: (String, String) =
        sqlx::query_as("SELECT email, updated_by FROM user_plans WHERE email = 'moi@plan.test'")
            .fetch_one(&mut *c)
            .await
            .unwrap();
    assert_eq!(row, ("moi@plan.test".to_owned(), "signup".to_owned()));
    drop(c);
    let err = create_org(&e.db, &e.platform, r.admin_user_id, "Công ty hai")
        .await
        .unwrap_err();
    match err {
        ProvisionError::PlanLimit(l) => {
            assert_eq!((l.kind, l.plan, l.limit), (LimitKind::Companies, Plan::Free, 1));
            assert!(l.message().contains("Free"), "{}", l.message());
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn pro_3_cong_ty_enterprise_khong_gioi_han_tat_goi_ve_free() {
    let e = env("plan_org").await;
    let r = provision_company(&e.db, &e.platform, &input("pro@plan.test", "P1"))
        .await
        .unwrap();
    let uid = r.admin_user_id;
    dat_goi(&e, "pro@plan.test", Plan::Pro, true).await;
    create_org(&e.db, &e.platform, uid, "P2").await.unwrap();
    create_org(&e.db, &e.platform, uid, "P3").await.unwrap();
    let err = create_org(&e.db, &e.platform, uid, "P4").await.unwrap_err();
    assert!(matches!(err, ProvisionError::PlanLimit(l) if l.limit == 3 && l.plan == Plan::Pro));
    dat_goi(&e, "pro@plan.test", Plan::Enterprise, true).await;
    create_org(&e.db, &e.platform, uid, "P4").await.unwrap();
    create_org(&e.db, &e.platform, uid, "P5").await.unwrap();
    // Tắt gói: rơi về Free (đã có 5 công ty ⇒ không tạo thêm được, dữ liệu cũ vẫn giữ).
    dat_goi(&e, "pro@plan.test", Plan::Enterprise, false).await;
    let err = create_org(&e.db, &e.platform, uid, "P6").await.unwrap_err();
    assert!(matches!(err, ProvisionError::PlanLimit(l) if l.plan == Plan::Free && l.disabled));
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn hai_lan_tao_cong_ty_dong_thoi_khong_vuot_tran() {
    let e = env("plan_race").await;
    let r = provision_company(&e.db, &e.platform, &input("dua@plan.test", "D1"))
        .await
        .unwrap();
    dat_goi(&e, "dua@plan.test", Plan::Pro, true).await;
    let mut hs = Vec::new();
    for i in 0..6 {
        let (db, p) = (e.db.clone(), e.platform.clone());
        let uid = r.admin_user_id;
        hs.push(tokio::spawn(
            async move { create_org(&db, &p, uid, &format!("D{i}")).await },
        ));
    }
    let mut ok = 0;
    for h in hs {
        if h.await.unwrap().is_ok() {
            ok += 1;
        }
    }
    assert_eq!(ok, 2, "Pro 3 công ty, đã có 1 ⇒ chỉ thêm được 2");
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn tran_khach_hang_theo_goi_cua_chu_so_huu() {
    let e = env("plan_contacts").await;
    let r = provision_company(&e.db, &e.platform, &input("kh@plan.test", "K1"))
        .await
        .unwrap();
    let org = r.company;
    them_khach(&e.t, org, 49).await;
    let mut c = e.t.org_conn(org).await;
    assert_eq!(plans::count_contacts(&mut c).await.unwrap(), 49);
    plans::assert_contact_capacity(&mut c).await.unwrap();
    assert!(plans::has_contact_capacity(&mut c, "thử").await.unwrap());
    drop(c);
    them_khach_them(&e.t, org, 49, 1).await;
    let mut c = e.t.org_conn(org).await;
    let hit = plans::contact_limit_hit(&mut c).await.unwrap().expect("Free đủ 50");
    assert_eq!((hit.kind, hit.plan, hit.limit), (LimitKind::Contacts, Plan::Free, 50));
    let err = plans::assert_contact_capacity(&mut c).await.unwrap_err();
    assert_eq!(err.response(true).0, 403);
    assert!(!plans::has_contact_capacity(&mut c, "thử").await.unwrap());
    // Khách đã xoá mềm không tính.
    sqlx::query("UPDATE contacts SET deleted_at = now() WHERE phone = '0900000000'")
        .execute(&mut c)
        .await
        .unwrap();
    plans::assert_contact_capacity(&mut c).await.unwrap();
    drop(c);
    // Pro: 5000 ⇒ còn rộng; Enterprise: không đếm; tắt Pro ⇒ về Free.
    dat_goi(&e, "kh@plan.test", Plan::Pro, true).await;
    let mut c = e.t.org_conn(org).await;
    plans::assert_contact_capacity(&mut c).await.unwrap();
    drop(c);
    dat_goi(&e, "kh@plan.test", Plan::Pro, false).await;
    them_khach_them(&e.t, org, 100, 1).await; // lấp lại 50 (1 đã xoá mềm)
    let mut c = e.t.org_conn(org).await;
    assert!(
        plans::contact_limit_hit(&mut c)
            .await
            .unwrap()
            .is_some_and(|l| l.plan == Plan::Free && l.disabled)
    );
    drop(c);
    dat_goi(&e, "kh@plan.test", Plan::Enterprise, true).await;
    let mut c = e.t.org_conn(org).await;
    assert!(plans::contact_limit_hit(&mut c).await.unwrap().is_none());
}

async fn them_khach_them(t: &TestDatabase, org: OrgRef, from: usize, n: usize) {
    let mut c = t.org_conn(org).await;
    for i in from..from + n {
        sqlx::query("INSERT INTO contacts (phone, full_name, updated_at) VALUES ($1, 'Khách thử', now())")
            .bind(format!("09{i:08}"))
            .execute(&mut c)
            .await
            .unwrap();
    }
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn rls_user_plans_chi_thay_goi_cua_minh_ghi_chi_platform() {
    let e = env("plan_rls").await;
    let a = provision_company(&e.db, &e.platform, &input("a@plan.test", "A"))
        .await
        .unwrap();
    provision_company(&e.db, &e.platform, &input("b@plan.test", "B"))
        .await
        .unwrap();
    let mut c = e.t.org_conn(a.company).await;
    let emails: Vec<String> = sqlx::query_scalar("SELECT email FROM user_plans ORDER BY email")
        .fetch_all(&mut c)
        .await
        .unwrap();
    assert_eq!(emails, vec!["a@plan.test".to_owned()]);
    let w = sqlx::query("UPDATE user_plans SET plan = 'enterprise' WHERE email = 'a@plan.test'")
        .execute(&mut c)
        .await;
    assert!(
        w.map(|r| r.rows_affected()).unwrap_or(0) == 0,
        "kết nối tổ chức không được ghi gói"
    );
    let ins = sqlx::query("INSERT INTO user_plans (email, plan) VALUES ('x@plan.test', 'pro')")
        .execute(&mut c)
        .await;
    assert!(ins.is_err());
}

const MIGRATION_0039: &str = include_str!("../../../prisma/migrations/0039_goi_dich_vu/migration.sql");

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn migration_bu_enterprise_cho_nguoi_da_co_du_bi_rls_ep_ca_chu_bang() {
    let t = TestDatabase::new("plan_mig").await;
    let mut o = t.owner().await;
    // Người dùng "cũ" (hai email chỉ khác hoa thường) và một dòng gói đã đặt tay: chạy lại không đè.
    exec(
        &mut o,
        "INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('Cu@Plan.Test','x','Cũ','active',now());
         DELETE FROM user_plans;
         INSERT INTO user_plans (email, plan, updated_by) VALUES ('da@plan.test', 'pro', 'tay');
         INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('da@plan.test','x','Đã','active',now());",
    )
    .await;
    // Đoạn bù dòng của migration, chạy dưới role ứng dụng (chịu RLS như chủ bảng bị FORCE), chưa bật platform từ ngoài.
    let (a, b) = (
        MIGRATION_0039.find("-- BACKFILL-BEGIN").expect("dấu BACKFILL-BEGIN"),
        MIGRATION_0039.find("-- BACKFILL-END").expect("dấu BACKFILL-END"),
    );
    let backfill = &MIGRATION_0039[a..b];
    let mut app = t.org_conn(OrgRef::new(1).unwrap()).await;
    exec(&mut app, "SELECT set_config('app.org_id', '', false)").await;
    exec(&mut app, backfill).await;
    exec(&mut app, backfill).await; // chạy lại cho cùng kết quả
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT email, plan FROM user_plans ORDER BY email")
        .fetch_all(&mut o)
        .await
        .unwrap();
    assert_eq!(
        rows,
        vec![
            ("cu@plan.test".to_owned(), "enterprise".to_owned()),
            ("da@plan.test".to_owned(), "pro".to_owned())
        ]
    );
    assert!(
        sqlx::query("INSERT INTO user_plans (email, plan) VALUES ('Hoa@Plan.Test', 'free')")
            .execute(&mut o)
            .await
            .is_err(),
        "email phải chữ thường"
    );
    assert!(
        sqlx::query("INSERT INTO user_plans (email, plan) VALUES ('la@plan.test', 'gold')")
            .execute(&mut o)
            .await
            .is_err(),
        "gói lạ bị CHECK chặn"
    );
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn dem_cong_ty_so_huu_bo_cong_ty_da_xoa() {
    let e = env("plan_owned").await;
    let r = provision_company(&e.db, &e.platform, &input("chu@plan.test", "C1"))
        .await
        .unwrap();
    let uid = r.admin_user_id;
    let mut pc = e.db.platform().acquire().await.unwrap();
    assert_eq!(plans::count_owned_orgs(&mut pc, uid).await.unwrap(), 1);
    let err = create_org(&e.db, &e.platform, uid, "C2").await.unwrap_err();
    assert!(matches!(err, ProvisionError::PlanLimit(_)), "Free đủ 1 công ty");
    // Xoá công ty (đúng cách `DELETE /org` đánh dấu) ⇒ không còn tính, tạo lại được.
    sqlx::query("UPDATE orgs SET status = 'deleted', deleted_at = now() WHERE id = $1")
        .bind(i64::from(r.company.id()))
        .execute(&mut *pc)
        .await
        .unwrap();
    assert_eq!(plans::count_owned_orgs(&mut pc, uid).await.unwrap(), 0);
    drop(pc);
    create_org(&e.db, &e.platform, uid, "C2").await.unwrap();
    let mut pc = e.db.platform().acquire().await.unwrap();
    assert_eq!(plans::count_owned_orgs(&mut pc, uid).await.unwrap(), 1);
    // (Chủ sở hữu không thể bị gỡ/khoá khỏi chính công ty: ràng buộc `org_members_owner_active_check`.)
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn bu_nguoi_lot_khe_chuyen_giao_khi_khoi_dong_lap_lai_duoc() {
    let e = env("plan_boot").await;
    // Người tạo bởi bản CŨ (không qua ensure_free): có hàng users nhưng không có dòng gói.
    provision_company(&e.db, &e.platform, &input("cu@plan.test", "Cu"))
        .await
        .unwrap();
    {
        let mut c = e.t.owner().await;
        exec(&mut c, "DELETE FROM user_plans WHERE email = 'cu@plan.test'").await;
        // Migration đã ghi mốc lúc tạo DB; đặt mốc = bây giờ để "cu" nằm TRƯỚC mốc (người tạo trước lần bật gói).
        exec(&mut c, "UPDATE plan_rollout SET started_at = now() WHERE id = 1").await;
    }
    let mut pc = e.db.platform().acquire().await.unwrap();
    assert_eq!(plans::backfill_legacy_users(&mut pc).await.unwrap(), 1);
    assert_eq!(
        plans::plan_of_email(&mut pc, "cu@plan.test").await.unwrap().plan,
        Plan::Enterprise
    );
    // Lặp lại: không ghi thêm, không đổi gói đã được quản trị hạ.
    plans::set_plan(&mut pc, "cu@plan.test", Plan::Free, true, "admin")
        .await
        .unwrap();
    assert_eq!(plans::backfill_legacy_users(&mut pc).await.unwrap(), 0);
    assert_eq!(
        plans::plan_of_email(&mut pc, "cu@plan.test").await.unwrap().plan,
        Plan::Free
    );
    drop(pc);
    // Người đăng ký SAU mốc khởi động mà không có dòng (lỗi đường tạo khác) vẫn là Free, không bị bù lên Enterprise.
    provision_company(&e.db, &e.platform, &input("moi@plan.test", "Moi"))
        .await
        .unwrap();
    {
        let mut c = e.t.owner().await;
        exec(&mut c, "DELETE FROM user_plans WHERE email = 'moi@plan.test'").await;
    }
    let mut pc = e.db.platform().acquire().await.unwrap();
    assert_eq!(plans::backfill_legacy_users(&mut pc).await.unwrap(), 0);
    assert_eq!(
        plans::plan_of_email(&mut pc, "moi@plan.test").await.unwrap().plan,
        Plan::Free
    );
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn dem_khach_nhieu_cong_ty_mot_lan_goi_chi_platform_va_co_chi_muc_email() {
    let e = env("plan_cnt").await;
    let a = provision_company(&e.db, &e.platform, &input("a@plan.test", "A"))
        .await
        .unwrap();
    let b = provision_company(&e.db, &e.platform, &input("b@plan.test", "B"))
        .await
        .unwrap();
    // Công ty mới có sẵn vài khách mẫu: lấy số thật bằng kết nối công ty rồi so với hàm gom.
    them_khach(&e.t, a.company, 3).await;
    them_khach(&e.t, b.company, 1).await;
    let real = |org: OrgRef| {
        let t = &e.t;
        async move {
            let mut c = t.org_conn(org).await;
            plans::count_contacts(&mut c).await.unwrap()
        }
    };
    let (na, nb) = (real(a.company).await, real(b.company).await);
    assert!(na > nb);
    // Khách xoá mềm không tính.
    {
        let mut c = e.t.org_conn(a.company).await;
        sqlx::query("UPDATE contacts SET deleted_at = now() WHERE phone = '0900000000'")
            .execute(&mut c)
            .await
            .unwrap();
    }
    let na = na - 1;
    let mut pc = e.db.platform().acquire().await.unwrap();
    let rows: Vec<(i64, i64)> = sqlx::query_as("SELECT oid, cnt FROM platform_contact_counts($1, $2) ORDER BY oid")
        .bind(vec![i64::from(a.company.id()), i64::from(b.company.id())])
        .bind(vec![Some(1_000_000_i64), Some(1_000_000_i64)])
        .fetch_all(&mut *pc)
        .await
        .unwrap();
    assert_eq!(
        rows,
        vec![(i64::from(a.company.id()), na), (i64::from(b.company.id()), nb)]
    );
    // Trần: đếm dừng ở trần + 1; trần NULL (Enterprise) ⇒ cnt NULL, không đếm.
    let capped: Vec<(i64, Option<i64>)> =
        sqlx::query_as("SELECT oid, cnt FROM platform_contact_counts($1, $2) ORDER BY oid")
            .bind(vec![i64::from(a.company.id()), i64::from(b.company.id())])
            .bind(vec![Some(1_i64), None])
            .fetch_all(&mut *pc)
            .await
            .unwrap();
    assert_eq!(
        capped,
        vec![
            (i64::from(a.company.id()), Some(na.min(2))),
            (i64::from(b.company.id()), None)
        ],
        "trần 1 ⇒ đếm tối đa 2; Enterprise ⇒ null"
    );
    // Sau lời gọi, kết nối platform không bị "dính" app.org_id của công ty nào.
    let after: Option<String> = sqlx::query_scalar("SELECT nullif(current_setting('app.org_id', true), '')")
        .fetch_one(&mut *pc)
        .await
        .unwrap();
    assert_eq!(after, None);
    // Kết nối CÔNG TY không được gọi (không đếm lén công ty khác).
    let mut tc = e.t.org_conn(a.company).await;
    let denied = sqlx::query("SELECT * FROM platform_contact_counts($1, $2)")
        .bind(vec![i64::from(b.company.id())])
        .bind(vec![Some(10_i64)])
        .fetch_all(&mut tc)
        .await;
    assert!(denied.is_err(), "kết nối công ty phải bị từ chối");
    // Chỉ mục tra email không phân biệt hoa thường có mặt.
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM pg_indexes WHERE indexname = 'users_lower_email_idx'")
        .fetch_one(&mut *pc)
        .await
        .unwrap();
    assert_eq!(n, 1);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn khoi_phuc_hang_loat_kiem_theo_so_luong() {
    let e = env("plan_add").await;
    let r = provision_company(&e.db, &e.platform, &input("add@plan.test", "Add"))
        .await
        .unwrap();
    let mut c0 = e.t.org_conn(r.company).await;
    let have = plans::count_contacts(&mut c0).await.unwrap() as usize;
    drop(c0);
    them_khach(&e.t, r.company, 47 - have).await; // 47 khách
    let mut c = e.t.org_conn(r.company).await;
    assert_eq!(plans::count_contacts(&mut c).await.unwrap(), 47);
    // Thêm 3 ⇒ vừa đủ 50 (không vượt); thêm 4 ⇒ vượt.
    assert!(plans::contact_limit_hit_adding(&mut c, 3).await.unwrap().is_none());
    assert!(plans::contact_limit_hit_adding(&mut c, 4).await.unwrap().is_some());
    plans::assert_contact_capacity_for(&mut c, 3).await.unwrap();
    assert_eq!(
        plans::assert_contact_capacity_for(&mut c, 4)
            .await
            .unwrap_err()
            .response(true)
            .0,
        403
    );
    // Đếm dừng ở trần: không quét cả bảng.
    assert_eq!(plans::count_contacts_capped(&mut c, 10).await.unwrap(), 10);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn khoa_email_thong_nhat_trim_va_chu_thuong_o_rust_va_sql() {
    let e = env("plan_key").await;
    // Người dùng có email thừa khoảng trắng/hoa thường (như dữ liệu cũ): mọi chỗ cùng ra một khoá `lower(btrim(email))`.
    {
        let mut o = e.t.owner().await;
        exec(
            &mut o,
            "DELETE FROM user_plans;
             INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES (' Khoa@Plan.Test ','x','K','active',now());",
        )
        .await;
    }
    let mut pc = e.db.platform().acquire().await.unwrap();
    // Ghi bằng chuỗi lệch (khoảng trắng + hoa) ⇒ khoá chuẩn; tra bằng mọi biến thể đều thấy.
    plans::set_plan(&mut pc, "  KHOA@plan.test", Plan::Pro, true, "t")
        .await
        .unwrap();
    for v in ["khoa@plan.test", " Khoa@Plan.Test ", "KHOA@PLAN.TEST"] {
        assert_eq!(plans::plan_of_email(&mut pc, v).await.unwrap().plan, Plan::Pro, "{v}");
    }
    let keys: Vec<String> = sqlx::query_scalar("SELECT email FROM user_plans")
        .fetch_all(&mut *pc)
        .await
        .unwrap();
    assert_eq!(keys, vec!["khoa@plan.test".to_owned()]);
    // Chuỗi chuẩn hoá bằng Rust khớp khoá do SQL tính.
    let sql_key: String = sqlx::query_scalar("SELECT lower(btrim(' Khoa@Plan.Test '))")
        .fetch_one(&mut *pc)
        .await
        .unwrap();
    assert_eq!(plans::norm_email(" Khoa@Plan.Test "), sql_key);
    // Backfill dùng cùng khoá: dòng đã có (khoá chuẩn) không bị nhân đôi.
    plans::ensure_free(&mut pc, " KHOA@plan.test ").await.unwrap();
    plans::backfill_legacy_users(&mut pc).await.unwrap();
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM user_plans")
        .fetch_one(&mut *pc)
        .await
        .unwrap();
    assert_eq!(n, 1);
    let st = plans::plan_of_email(&mut pc, " Khoa@Plan.Test ").await.unwrap();
    assert_eq!(st.plan, Plan::Pro);
}

async fn dat_ghi_de(e: &Env, org: OrgRef, value: Option<&str>) {
    let mut c = e.t.org_conn(org).await;
    match value {
        Some(v) => {
            sqlx::query(
                "INSERT INTO settings (key, value, updated_at) VALUES ('org_plan', $1, now())
                 ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value",
            )
            .bind(v)
            .execute(&mut c)
            .await
            .unwrap();
        }
        None => {
            sqlx::query("DELETE FROM settings WHERE key = 'org_plan'")
                .execute(&mut c)
                .await
                .unwrap();
        }
    }
}

async fn goi_thuc_te(e: &Env, org: OrgRef) -> plans::OrgPlan {
    let mut c = e.t.org_conn(org).await;
    plans::org_plan(&mut c).await.unwrap()
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn goi_thuc_te_theo_chu_hoac_ghi_de_va_mac_dinh_la_khong_ghi_de() {
    let e = env("plan_eff").await;
    let r = provision_company(&e.db, &e.platform, &input("eff@plan.test", "E1"))
        .await
        .unwrap();
    let org = r.company;
    // Công ty mới đăng ký mang dòng `mac_dinh` = không ghi đè ⇒ theo gói chủ (Free).
    let p = goi_thuc_te(&e, org).await;
    assert_eq!(
        (p.tier.as_str(), p.source, p.owner_email.as_deref()),
        ("free", plans::PlanSource::Owner, Some("eff@plan.test"))
    );
    assert_eq!(p.max_users(), Some(3));
    assert!(!p.has_feature("ai_briefing") && p.has_feature("zalo_oa"));
    // Chủ lên Pro ⇒ công ty theo ngay: 30 người, đủ tính năng.
    dat_goi(&e, "eff@plan.test", Plan::Pro, true).await;
    let p = goi_thuc_te(&e, org).await;
    assert_eq!(
        (p.tier.as_str(), p.max_users(), p.has_feature("ai_briefing")),
        ("pro", Some(30), true)
    );
    // Ghi đè theo công ty thắng gói chủ.
    dat_ghi_de(&e, org, Some("enterprise")).await;
    let p = goi_thuc_te(&e, org).await;
    assert_eq!(
        (p.tier.as_str(), p.source, p.max_users()),
        ("enterprise", plans::PlanSource::Override, None)
    );
    dat_ghi_de(&e, org, Some("free")).await;
    assert_eq!(
        goi_thuc_te(&e, org).await.max_users(),
        Some(3),
        "ghi đè Free thắng cả chủ Pro"
    );
    // Giá trị cũ `mac_dinh` hoặc rác = không ghi đè.
    for raw in ["mac_dinh", "", "rac"] {
        dat_ghi_de(&e, org, Some(raw)).await;
        let p = goi_thuc_te(&e, org).await;
        assert_eq!(
            (p.tier.as_str(), p.source),
            ("pro", plans::PlanSource::Owner),
            "{raw:?}"
        );
    }
    dat_ghi_de(&e, org, None).await;
    assert_eq!(goi_thuc_te(&e, org).await.tier.as_str(), "pro");
    // Chủ bị tắt hoặc hết hạn ⇒ Free; xoá hạn ⇒ trở lại ngay.
    dat_goi(&e, "eff@plan.test", Plan::Pro, false).await;
    assert_eq!(goi_thuc_te(&e, org).await.tier.as_str(), "free");
    dat_goi(&e, "eff@plan.test", Plan::Pro, true).await;
    let mut pc = e.db.platform().acquire().await.unwrap();
    plans::set_expiry(
        &mut pc,
        "eff@plan.test",
        Some(chrono::Utc::now() - chrono::TimeDelta::hours(1)),
        "t",
    )
    .await
    .unwrap();
    drop(pc);
    let p = goi_thuc_te(&e, org).await;
    assert_eq!(p.tier.as_str(), "free");
    assert!(
        p.lapsed() && p.owner.expired && p.owner.plan == Plan::Pro,
        "gói đã đặt vẫn nhớ là Pro"
    );
    let mut pc = e.db.platform().acquire().await.unwrap();
    let st = plans::set_expiry(
        &mut pc,
        "eff@plan.test",
        Some(chrono::Utc::now() + chrono::TimeDelta::days(5)),
        "t",
    )
    .await
    .unwrap();
    assert!(!st.expired && st.expires_at.is_some());
    drop(pc);
    let p = goi_thuc_te(&e, org).await;
    assert_eq!(p.tier.as_str(), "pro");
    assert!(p.expires_at().is_some());
    let mut pc = e.db.platform().acquire().await.unwrap();
    plans::set_expiry(&mut pc, "eff@plan.test", None, "t").await.unwrap();
    drop(pc);
    assert!(goi_thuc_te(&e, org).await.expires_at().is_none());
    // Người chưa từng có dòng mà đặt hạn ⇒ tạo dòng Free kèm hạn.
    let mut pc = e.db.platform().acquire().await.unwrap();
    let st = plans::set_expiry(&mut pc, "moi-tinh@plan.test", Some(chrono::Utc::now()), "t")
        .await
        .unwrap();
    assert_eq!(st.plan, Plan::Free);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn cong_ty_1_khong_dong_ghi_de_la_custom() {
    let e = env("plan_c1").await;
    let org1 = OrgRef::new(1).unwrap();
    let p = goi_thuc_te(&e, org1).await;
    assert_eq!(
        (p.tier.as_str(), p.tier.label(), p.source),
        ("custom", "Tuỳ biến", plans::PlanSource::Override)
    );
    assert_eq!((p.max_users(), p.has_feature("ai_briefing")), (None, true));
    assert_eq!(p.tier.limits().channel.bulk_messages_per_day, 5000);
    // Công ty 1 chọn `mac_dinh` rõ ràng ⇒ theo chủ.
    dat_ghi_de(&e, org1, Some("mac_dinh")).await;
    assert_eq!(goi_thuc_te(&e, org1).await.source, plans::PlanSource::Owner);
    dat_ghi_de(&e, org1, None).await;
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn ha_goi_khong_xoa_khong_da_nguoi_chi_chan_them() {
    let e = env("plan_down").await;
    let r = provision_company(&e.db, &e.platform, &input("ha@plan.test", "H1"))
        .await
        .unwrap();
    let org = r.company;
    dat_goi(&e, "ha@plan.test", Plan::Pro, true).await;
    // 5 người đang hoạt động (chủ + 4) và 60 khách khi còn Pro.
    {
        let mut c = e.t.org_conn(org).await;
        for i in 0..4 {
            sqlx::query("INSERT INTO users (email, password_hash, full_name, updated_at) VALUES ($1, '', 'N', now())")
                .bind(format!("nv{i}@plan.test"))
                .execute(&mut c)
                .await
                .unwrap();
        }
    }
    them_khach(&e.t, org, 60).await;
    // Hạ về Free (3 người, 50 khách).
    dat_goi(&e, "ha@plan.test", Plan::Free, true).await;
    let mut c = e.t.org_conn(org).await;
    assert_eq!(plans::org_max_users(&mut c).await.unwrap(), Some(3));
    let active: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM org_members WHERE org_id = trinity_org_id() AND removed_at IS NULL AND status = 'active'",
    )
    .fetch_one(&mut c)
    .await
    .unwrap();
    assert_eq!(active, 5, "không ai bị đá khi hạ gói");
    assert_eq!(plans::count_contacts(&mut c).await.unwrap(), 60, "không xoá khách");
    // Chỉ chặn TẠO THÊM khách.
    assert!(plans::contact_limit_hit(&mut c).await.unwrap().is_some());
}
