//! Công tắc `PLAN_LIMITS_ENABLED` TẮT (mặc định của bản tự cài mã nguồn mở, docs/goi-dich-vu.md): mọi người dùng như Enterprise, không
//! chặn công ty/khách dù là gói Free; bảng gói và đổi gói vẫn hoạt động. Tệp riêng vì công tắc là trạng thái toàn tiến trình.
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p trinity-db --test plans_off_pg -- --ignored`

use trinity_db::plans::{self, Plan};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, create_org, provision_company};
use trinity_db::testing::TestDatabase;

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn tat_cong_tac_thi_goi_free_khong_bi_chan_ma_bang_goi_van_chay() {
    plans::set_limits_enabled(false);
    assert!(!plans::limits_enabled());
    let t = TestDatabase::new("plan_off").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let r = provision_company(
        &db,
        &platform,
        &ProvisionInput {
            company_name: "A".into(),
            admin_email: "chu@off.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    // Dòng gói vẫn được ghi (free) và đổi gói vẫn chạy.
    let mut pc = db.platform().acquire().await.unwrap();
    let st = plans::plan_of_email(&mut pc, "chu@off.test").await.unwrap();
    assert_eq!(st.plan, Plan::Free);
    plans::set_plan(&mut pc, "chu@off.test", Plan::Pro, false, "admin")
        .await
        .unwrap();
    drop(pc);
    // Công ty thứ 2 và thứ 3 tạo được dù Free (và gói bị tắt).
    create_org(&db, &platform, r.admin_user_id, "B").await.unwrap();
    create_org(&db, &platform, r.admin_user_id, "C").await.unwrap();
    // Khách vượt 50: không bị chặn ở đường người dùng lẫn đường tự động.
    let mut c = t.org_conn(r.company).await;
    sqlx::query(
        "INSERT INTO contacts (phone, full_name, updated_at)
         SELECT '07' || lpad(g::text, 8, '0'), 'Khách', now() FROM generate_series(1, 60) g",
    )
    .execute(&mut c)
    .await
    .unwrap();
    assert!(plans::contact_limit_hit(&mut c).await.unwrap().is_none());
    plans::assert_contact_capacity(&mut c).await.unwrap();
    assert!(plans::has_contact_capacity(&mut c, "test").await.unwrap());
}

/// Tắt giới hạn ⇒ kiểm hạn mức trả sớm, KHÔNG đụng DB: chạy trên kết nối đang ở giao dịch bị huỷ (mọi câu SQL sẽ lỗi) mà vẫn `Ok`.
#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn tat_cong_tac_thi_kiem_han_muc_khach_tra_som_khong_hoi_db() {
    use sqlx::Connection;
    plans::set_limits_enabled(false);
    let t = TestDatabase::new("plan_off_early").await;
    let mut c = t.owner().await;
    let mut tx = c.begin().await.unwrap();
    assert!(sqlx::query("SELECT 1/0").execute(&mut *tx).await.is_err()); // giao dịch hỏng: câu kế tiếp đều lỗi
    assert!(sqlx::query("SELECT 1").execute(&mut *tx).await.is_err());
    assert!(plans::contact_limit_hit(&mut tx).await.unwrap().is_none());
    assert!(plans::contact_limit_hit_adding(&mut tx, 1000).await.unwrap().is_none());
    plans::assert_contact_capacity(&mut tx).await.unwrap();
    assert!(plans::has_contact_capacity(&mut tx, "test").await.unwrap());
}

/// Công tắc tắt: người dùng và tính năng không giới hạn (như Enterprise), hạn mức kênh áp mức Enterprise, dù chủ chỉ Free.
#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn tat_cong_tac_thi_goi_thuc_te_la_enterprise_nguoi_dung_tinh_nang_khong_gioi_han() {
    plans::set_limits_enabled(false);
    let t = TestDatabase::new("plan_off_eff").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let r = provision_company(
        &db,
        &platform,
        &ProvisionInput {
            company_name: "A".into(),
            admin_email: "chu@off2.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    let mut c = t.org_conn(r.company).await;
    let p = plans::org_plan(&mut c).await.unwrap();
    assert_eq!(p.tier.as_str(), "free", "gói đã đặt vẫn là Free");
    assert_eq!(p.for_limits().as_str(), "enterprise");
    assert_eq!((p.max_users(), p.has_feature("lead_scoring")), (None, true));
    assert_eq!(p.for_limits().limits().channel.bulk_messages_per_day, 5000);
    assert_eq!(plans::org_max_users(&mut c).await.unwrap(), None);
}
