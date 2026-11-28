//! M09: team trên Postgres thật (`public` đã migrate bằng Prisma, như job Rust pg tests của CI).
//!
//! Chạy: `TEST_DATABASE_URL=postgresql://$USER@localhost:5432/trinity_<tên> cargo test -p mod-teams --test pg -- --ignored`
//! Hai test dùng dữ liệu mang tiền tố `m09` và tự dọn; chạy tuần tự (cùng đọc cả bảng `teams`/`users`).

use mod_teams::teams::{self, CreateTeam, UpdateTeam};
use sqlx::PgConnection;
use trinity_db::{CompanyRef, Db, DbConfig};

async fn conn() -> trinity_db::TenantConn {
    let url = std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL");
    let mut cfg = DbConfig::new(url);
    cfg.pool_size = 2;
    let db = Db::connect(&cfg).await.expect("nối DB");
    db.tenant(CompanyRef::DEFAULT)
        .await
        .expect("tenant")
        .acquire()
        .await
        .expect("acquire")
}

fn status(e: trinity_kernel::error::AppError) -> (u16, String) {
    let (s, b) = e.response(true);
    (s, serde_json::to_string(&b.message).unwrap())
}

fn serial() -> &'static tokio::sync::Mutex<()> {
    static S: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    S.get_or_init(|| tokio::sync::Mutex::new(()))
}

async fn clean(c: &mut PgConnection) {
    sqlx::query("UPDATE users SET team_id = NULL WHERE team_id IN (SELECT id FROM teams WHERE name LIKE 'm09%')")
        .execute(&mut *c)
        .await
        .unwrap();
    sqlx::query("DELETE FROM teams WHERE name LIKE 'm09%'")
        .execute(&mut *c)
        .await
        .unwrap();
    sqlx::query("DELETE FROM users WHERE email LIKE 'm09-%@test.local'")
        .execute(&mut *c)
        .await
        .unwrap();
}

async fn user(c: &mut PgConnection, n: &str, manager: Option<i32>) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO users (email, password_hash, full_name, manager_id, updated_at) VALUES ($1, 'x', $2, $3, now()) RETURNING id",
    )
    .bind(format!("m09-{n}@test.local"))
    .bind(format!("M09 {n}"))
    .bind(manager)
    .fetch_one(c)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn vong_doi_team_va_thanh_vien() {
    let _g = serial().lock().await;
    let mut c = conn().await;
    clean(&mut c).await;
    let lead = user(&mut c, "lead", None).await;
    let direct = user(&mut c, "direct", None).await;
    let under = user(&mut c, "under", Some(lead)).await;

    let t = teams::create(
        &mut c,
        &CreateTeam {
            name: "  m09 Nhóm A ".into(),
            department: Some("  Kinh doanh ".into()),
            description: Some("   ".into()),
            team_lead_id: Some(lead),
            color: Some("#ABCDEF".into()),
        },
    )
    .await
    .expect("tạo");
    assert_eq!(t.name, "m09 Nhóm A");
    assert_eq!(t.department.as_deref(), Some("Kinh doanh"));
    assert_eq!(t.description, None);
    assert_eq!(t.color.as_deref(), Some("#abcdef"));
    assert_eq!(t.team_lead_name.as_deref(), Some("M09 lead"));
    // Chưa gán trực tiếp: trưởng nhóm và người dưới quyền tính theo cây quản lý.
    assert_eq!(t.member_count, 2);
    let json = serde_json::from_str::<serde_json::Value>(&serde_json::to_string(&t).unwrap()).unwrap();
    let keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
    assert_eq!(
        keys,
        [
            "id",
            "name",
            "department",
            "description",
            "team_lead_id",
            "team_lead_name",
            "color",
            "member_count"
        ]
    );

    // Trùng tên ⇒ 409; người phụ trách không tồn tại ⇒ 400.
    let dup = teams::create(
        &mut c,
        &CreateTeam {
            name: "m09 Nhóm A".into(),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(status(dup.unwrap_err()).0, 409);
    let bad = teams::create(
        &mut c,
        &CreateTeam {
            name: "m09 B".into(),
            team_lead_id: Some(-5),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(status(bad.unwrap_err()).0, 400);
    let empty = teams::create(
        &mut c,
        &CreateTeam {
            name: "   ".into(),
            ..Default::default()
        },
    )
    .await;
    assert_eq!(
        status(empty.unwrap_err()),
        (400, "\"Tên team không được rỗng\"".to_owned())
    );

    // Gán trực tiếp: bỏ trùng và id không dương; chỉ người dùng chưa xoá.
    let added = teams::add_members(&mut c, t.id, &[direct, direct, 0, -3])
        .await
        .unwrap();
    assert_eq!(added.added, 1);
    assert_eq!(teams::add_members(&mut c, t.id, &[]).await.unwrap().added, 0);
    assert_eq!(
        status(teams::add_members(&mut c, 0, &[direct]).await.unwrap_err()).0,
        404
    );
    let members = teams::list_members(&mut c, t.id).await.unwrap();
    assert_eq!(members.len(), 1);
    assert_eq!(members[0].user_id, direct);
    assert_eq!(members[0].email.as_deref(), Some("m09-direct@test.local"));
    assert_eq!(members[0].role, None);
    assert_eq!(teams::find_one(&mut c, t.id).await.unwrap().member_count, 3);

    // Sửa: null xoá, vắng giữ nguyên, màu sai thành null.
    let upd: UpdateTeam = serde_json::from_str(r#"{"department":null,"color":"xanh","name":" m09 Nhóm A2 "}"#).unwrap();
    let t2 = teams::update(&mut c, t.id, &upd).await.unwrap();
    assert_eq!((t2.name.as_str(), t2.department, t2.color), ("m09 Nhóm A2", None, None));
    assert_eq!(t2.team_lead_id, Some(lead));
    let upd: UpdateTeam = serde_json::from_str(r#"{"team_lead_id":null}"#).unwrap();
    assert_eq!(teams::update(&mut c, t.id, &upd).await.unwrap().team_lead_id, None);
    assert_eq!(
        status(teams::update(&mut c, 0, &UpdateTeam::default()).await.unwrap_err()).0,
        404
    );

    // Bộ lọc: team không có người phụ trách chỉ hiện khi include_unled và có người gán trực tiếp.
    assert!(
        !teams::list_for_filter(&mut c, false)
            .await
            .unwrap()
            .iter()
            .any(|r| r.id == t.id)
    );
    assert!(
        teams::list_for_filter(&mut c, true)
            .await
            .unwrap()
            .iter()
            .any(|r| r.id == t.id)
    );
    let lf = teams::list_team_lead_filter(&mut c).await.unwrap();
    // Người đang quản lý người khác nhưng chưa có team xuất hiện với tên họ.
    assert!(
        lf.iter().any(|r| r.team_lead_id == lead && r.name == "M09 lead"),
        "{lf:?}"
    );

    // Gỡ thành viên: đúng team mới được, sai team ⇒ 404.
    assert_eq!(
        status(teams::remove_member(&mut c, t.id, under).await.unwrap_err()).0,
        404
    );
    teams::remove_member(&mut c, t.id, direct).await.unwrap();
    assert!(teams::list_members(&mut c, t.id).await.unwrap().is_empty());

    // Xoá team gỡ team_id nhưng giữ người dùng.
    teams::add_members(&mut c, t.id, &[direct]).await.unwrap();
    teams::remove(&mut c, t.id).await.unwrap();
    assert_eq!(status(teams::find_one(&mut c, t.id).await.unwrap_err()).0, 404);
    let tid: Option<i32> = sqlx::query_scalar("SELECT team_id FROM users WHERE id = $1")
        .bind(direct)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(tid, None);
    clean(&mut c).await;
}
