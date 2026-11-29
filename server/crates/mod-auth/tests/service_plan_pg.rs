//! `service_plan` của `GET /org` (docs/goi-dich-vu.md): chỉ đếm khách khi có trần; tắt giới hạn hoặc gói không giới hạn thì
//! `usage.contacts = null` (khỏi quét bảng khách); còn lại đếm dừng ở trần + 1. Tệp riêng vì công tắc giới hạn là toàn tiến trình.
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p mod-auth --test service_plan_pg -- --ignored`

use mod_auth::{AuthConfig, AuthService};
use trinity_auth::{OrgRole, Security};
use trinity_db::plans::{self, Plan};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_storage::LocalUploadsStore;

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn usage_contacts_bo_dem_khi_tat_gioi_han_hoac_enterprise_con_lai_dem_co_tran() {
    let t = TestDatabase::new("svc_plan").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let r = provision_company(
        &db,
        &platform,
        &ProvisionInput {
            company_name: "A".into(),
            admin_email: "chu@svc.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    {
        let mut c = t.org_conn(r.company).await;
        sqlx::query(
            "INSERT INTO contacts (phone, full_name, updated_at)
             SELECT '07' || lpad(g::text, 8, '0'), 'Khách', now() FROM generate_series(1, 60) g",
        )
        .execute(&mut c)
        .await
        .unwrap();
    }
    let dir = std::env::temp_dir().join(format!("svc-plan-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let cfg = AuthConfig::from_lookup(|k| (k == "JWT_SECRET").then(|| "svc-plan-secret".to_owned())).unwrap();
    let svc = AuthService::new(
        db.clone(),
        platform.clone(),
        Security::new(db.clone(), platform.clone(), false),
        LocalUploadsStore::new(&dir),
        cfg,
    );
    let usage = || async {
        let v = svc.current_org(r.company, OrgRole::Owner).await.unwrap();
        v["service_plan"].clone()
    };
    // Bật giới hạn, Free (trần 50): đếm dừng ở trần + 1 = 51 dù có 60+ khách.
    plans::set_limits_enabled(true);
    let p = usage().await;
    assert_eq!(p["limits_enabled"], true);
    assert_eq!(p["usage"]["contacts"], 51, "{p}");
    // Enterprise: không giới hạn ⇒ không đếm.
    let mut pc = db.platform().acquire().await.unwrap();
    plans::set_plan(&mut pc, "chu@svc.test", Plan::Enterprise, true, "t")
        .await
        .unwrap();
    drop(pc);
    let p = usage().await;
    assert!(p["usage"]["contacts"].is_null(), "{p}");
    // Tắt giới hạn: không đếm dù gói thật là Free.
    let mut pc = db.platform().acquire().await.unwrap();
    plans::set_plan(&mut pc, "chu@svc.test", Plan::Free, true, "t")
        .await
        .unwrap();
    drop(pc);
    plans::set_limits_enabled(false);
    let p = usage().await;
    assert_eq!(p["limits_enabled"], false);
    assert!(p["usage"]["contacts"].is_null(), "{p}");
}
