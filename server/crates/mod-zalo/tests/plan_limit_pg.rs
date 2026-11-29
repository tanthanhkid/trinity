//! Zalo OA khi công ty đủ trần khách của gói (docs/goi-dich-vu.md): tin nhắn vẫn được lưu bởi người gọi, chỉ việc TẠO khách bị
//! bỏ qua (`None`); khách đã có thì vẫn tìm thấy.
//!
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p mod-zalo --test plan_limit_pg -- --ignored`

use mod_zalo::contacts::{LinkInput, find_or_create};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn du_tran_khach_khong_tao_khach_moi_nhung_van_tim_khach_co_san() {
    trinity_db::plans::set_limits_enabled(true);
    let t = TestDatabase::new("plan_zalo").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let r = provision_company(
        &db,
        &platform,
        &ProvisionInput {
            company_name: "Cty".into(),
            admin_email: "chu@plan-zalo.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    let mut c = t.org_conn(r.company).await;
    // Điền đủ 50 khách (kể cả khách mẫu có sẵn).
    sqlx::query(
        "INSERT INTO contacts (phone, full_name, updated_at)
         SELECT '07' || lpad(g::text, 8, '0'), 'Khách', now()
           FROM generate_series(1, 50 - (SELECT count(*)::int FROM contacts WHERE deleted_at IS NULL)) g",
    )
    .execute(&mut c)
    .await
    .unwrap();
    let new = LinkInput {
        zalo_user_id: "zalo-moi",
        phone: Some("0912345678"),
        name: Some("Khách Zalo"),
        owner_user_id: r.admin_user_id,
    };
    assert_eq!(
        find_or_create(&mut c, &new).await.unwrap(),
        None,
        "đủ trần ⇒ không tạo khách"
    );
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM contacts WHERE phone LIKE '%912345678'")
        .fetch_one(&mut c)
        .await
        .unwrap();
    assert_eq!(n, 0);
    // Khách đã có (cùng SĐT) vẫn được tìm thấy dù đủ trần.
    sqlx::query("UPDATE contacts SET phone = '0912345678' WHERE phone = '0700000001'")
        .execute(&mut c)
        .await
        .unwrap();
    let found = find_or_create(&mut c, &new).await.unwrap();
    assert!(found.is_some(), "khách có sẵn vẫn ghép được");
}
