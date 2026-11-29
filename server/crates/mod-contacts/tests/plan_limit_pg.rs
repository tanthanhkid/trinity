//! Hạn mức khách hàng theo gói (docs/goi-dich-vu.md) qua đường tạo khách của người dùng: công ty Free đủ 50 khách ⇒ 403
//! `plan_limit_contacts`; nâng Pro thì tạo tiếp được; khách trùng vẫn báo 409 (kiểm trùng đứng trước hạn mức).
//!
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p mod-contacts --test plan_limit_pg -- --ignored`

use mod_contacts::Actor;
use mod_contacts::write::{CreateContact, create};
use serde_json::json;
use trinity_db::plans::{self, Plan};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_kernel::error::AppError;

fn status_and_label(e: AppError) -> (u16, String) {
    let (s, b) = e.response(true);
    (s, b.error)
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn goi_free_du_50_khach_thi_chan_403_nang_pro_thi_tao_tiep() {
    trinity_db::plans::set_limits_enabled(true);
    let t = TestDatabase::new("plan_ct").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let r = provision_company(
        &db,
        &platform,
        &ProvisionInput {
            company_name: "Cty".into(),
            admin_email: "chu@plan-ct.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    let tenant = db.tenant(r.company).await.unwrap();
    let actor = Actor {
        user_id: r.admin_user_id,
        is_admin: true,
        email: Some("chu@plan-ct.test".into()),
        mask_phones: false,
    };
    let source_id: i32 =
        sqlx::query_scalar("SELECT id FROM setting_options WHERE group_key = 'contact_source' ORDER BY id LIMIT 1")
            .fetch_one(&mut *tenant.acquire().await.unwrap())
            .await
            .unwrap();
    let dto = |n: usize| -> CreateContact {
        serde_json::from_value(json!({ "phone": format!("09{n:08}"), "full_name": "Khách", "source_id": source_id }))
            .unwrap()
    };
    // Công ty mới có sẵn vài khách mẫu: điền cho đủ đúng 50.
    let have = plans::count_contacts(&mut tenant.acquire().await.unwrap())
        .await
        .unwrap();
    for n in 0..(50 - have) as usize {
        create(&tenant, &actor, &dto(n + 1)).await.unwrap();
    }
    let err = create(&tenant, &actor, &dto(9999)).await.unwrap_err();
    assert_eq!(status_and_label(err), (403, "plan_limit_contacts".to_owned()));
    // Trùng số vẫn báo 409, không phải hạn mức.
    let dup = create(&tenant, &actor, &dto(1)).await.unwrap_err();
    assert_eq!(status_and_label(dup).0, 409);
    // Nâng Pro ⇒ tạo tiếp được.
    let mut pc = db.platform().acquire().await.unwrap();
    plans::set_plan(&mut pc, "chu@plan-ct.test", Plan::Pro, true, "test")
        .await
        .unwrap();
    drop(pc);
    create(&tenant, &actor, &dto(9999)).await.unwrap();
}
