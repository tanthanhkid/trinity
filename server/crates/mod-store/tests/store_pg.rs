//! M56 trên Postgres thật, đa tổ chức (bảng chung, tổ chức tạo bằng `provision_company`): giữ chỗ địa chỉ cửa hàng, trang công khai,
//! đặt đơn COD và chuyển khoản (QR VietQR), khách và ghi chú, sự kiện `store_order.*`, đơn theo phạm vi, giới hạn đặt đơn.
//!
//! Test tự tạo một DB trống (`<DB của TEST_DATABASE_URL>_m56_<pid>_<n>`), tạo hai công ty rồi xoá DB:
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/trinity_<tên> cargo test -p mod-store --test store_pg -- --ignored`

#![allow(clippy::result_large_err)]

use trinity_kernel::error::AppError;

use mod_store::settings::{self, StoreSettings};
use mod_store::shop::{self, OrderLimits, StoreError};
use mod_store::vietqr;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, PgConnection};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_db::{CompanyRef, Db};

struct Env {
    t: TestDatabase,
    db: Db,
    platform: Platform,
    a: CompanyRef,
    b: CompanyRef,
}

impl Env {
    /// Kết nối như ứng dụng gắn tổ chức `c` (RLS: chỉ thấy dòng của tổ chức đó).
    async fn conn(&self, c: CompanyRef) -> PgConnection {
        self.t.org_conn(c).await
    }

    async fn scalar(&self, c: CompanyRef, sql: &str) -> i64 {
        sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
            .fetch_one(&mut self.conn(c).await)
            .await
            .unwrap()
    }

    async fn tenant_conn(&self, c: CompanyRef) -> trinity_db::TenantConn {
        self.db.tenant(c).await.unwrap().acquire().await.unwrap()
    }
}

async fn env() -> Env {
    let t = TestDatabase::new("m56").await;
    let db = t.db(16);
    let platform = Platform::new(&db);
    let mk = |email: &str, name: &str| ProvisionInput {
        company_name: name.to_owned(),
        admin_email: email.to_owned(),
        admin_password: "mat-khau-thu-123".to_owned(),
        admin_name: format!("Chủ {name}"),
    };
    let a = provision_company(&db, &platform, &mk("a@m56.test", "Công ty A"))
        .await
        .unwrap()
        .company;
    let b = provision_company(&db, &platform, &mk("b@m56.test", "Công ty B"))
        .await
        .unwrap()
        .company;
    Env { t, db, platform, a, b }
}

fn input(v: &Value) -> serde_json::Map<String, Value> {
    v.as_object().unwrap().clone()
}

async fn save(e: &Env, c: CompanyRef, v: Value) -> Result<StoreSettings, trinity_kernel::error::AppError> {
    settings::save(&e.db, &e.platform, c, &input(&v), 1).await
}

async fn product(e: &Env, c: CompanyRef, code: &str, name: &str, price: Option<i64>, active: bool) -> i32 {
    sqlx::query_scalar(AssertSqlSafe(format!(
        "INSERT INTO products (code, name, price, is_active, updated_at) VALUES ('{code}', '{name}', {}, {active}, now()) RETURNING id",
        price.map_or("NULL".to_owned(), |p| p.to_string())
    )))
    .fetch_one(&mut e.conn(c).await)
    .await
    .unwrap()
}

async fn order(
    e: &Env,
    limits: &OrderLimits,
    c: CompanyRef,
    slug: &str,
    ip: &str,
    body: &Value,
) -> Result<shop::PlacedOrder, StoreError> {
    let mut conn = e.tenant_conn(c).await;
    shop::place_order(&mut conn, limits, true, slug, ip, body).await
}

/// Thông điệp của `AppError` như body phản hồi.
fn msg(e: AppError) -> String {
    match e.response(true).1.message {
        trinity_kernel::error::Message::One(s) => s,
        trinity_kernel::error::Message::Many(m) => m.join("; "),
    }
}

fn describe(e: StoreError) -> String {
    match e {
        StoreError::App(a) => msg(a),
        StoreError::RateLimited { retry_after_sec } => format!("429 {retry_after_sec}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn dia_chi_cua_hang_thuoc_mot_cong_ty() {
    let e = env().await;
    // A giữ địa chỉ; B không lấy được (409), kể cả viết hoa; B có địa chỉ khác thì được.
    let s = save(&e, e.a, json!({ "slug": "Cua-Hang-Ban-Dau", "name": "Shop A" }))
        .await
        .unwrap();
    assert_eq!((s.slug.as_str(), s.owner_user_id), ("cua-hang-ban-dau", Some(1)));
    let err = save(&e, e.b, json!({ "slug": "cua-hang-ban-dau", "name": "Shop B" }))
        .await
        .unwrap_err();
    assert_eq!(
        msg(err),
        "Địa chỉ trang bán hàng này đã có công ty khác dùng — chọn địa chỉ khác"
    );
    let err = save(&e, e.b, json!({ "slug": "CUA-HANG-BAN-DAU", "name": "Shop B" }))
        .await
        .unwrap_err();
    assert!(msg(err).contains("đã có công ty khác dùng"));
    save(&e, e.b, json!({ "slug": "shop-cua-b", "name": "Shop B" }))
        .await
        .unwrap();
    // Link công khai tìm công ty theo địa chỉ, không cần `?cid=`.
    use trinity_db::platform::RouteKind;
    assert_eq!(
        e.platform
            .company_for_route(RouteKind::StoreSlug, "cua-hang-ban-dau")
            .await
            .unwrap(),
        Some(e.a.id())
    );
    assert_eq!(
        e.platform
            .company_for_route(RouteKind::StoreSlug, "shop-cua-b")
            .await
            .unwrap(),
        Some(e.b.id())
    );
    // A đổi địa chỉ ⇒ nhả địa chỉ cũ; B lấy được.
    save(&e, e.a, json!({ "slug": "dia-chi-moi" })).await.unwrap();
    assert_eq!(
        e.platform
            .company_for_route(RouteKind::StoreSlug, "cua-hang-ban-dau")
            .await
            .unwrap(),
        None
    );
    save(&e, e.b, json!({ "slug": "cua-hang-ban-dau" })).await.unwrap();
    assert_eq!(
        e.platform
            .company_for_route(RouteKind::StoreSlug, "cua-hang-ban-dau")
            .await
            .unwrap(),
        Some(e.b.id())
    );
    // Lưu lại đúng địa chỉ của mình thì không sao; không đổi được giá trị client không được ghi.
    let s = save(
        &e,
        e.b,
        json!({ "slug": "cua-hang-ban-dau", "bank_notice": "x", "public_path": "/hack", "banks": [] }),
    )
    .await
    .unwrap();
    assert_eq!(s.bank_notice, None);
    let mut conn = e.tenant_conn(e.b).await;
    let view = settings::view(settings::load(&mut conn).await.unwrap(), e.b.id());
    assert_eq!(view.public_path, Some(format!("/s/cua-hang-ban-dau?cid={}", e.b.id())));
    assert_eq!(view.banks.len(), 45);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn dat_don_cod_chuyen_khoan_khach_va_su_kien() {
    let e = env().await;
    let a = e.a;
    let p1 = product(&e, a, "SP1", "Áo thun", Some(150_000), true).await;
    let p2 = product(&e, a, "SP2", "Quần jean", Some(300_000), true).await;
    let hidden = product(&e, a, "SP3", "Ẩn", Some(1000), false).await;
    let no_price = product(&e, a, "SP4", "Chưa giá", None, true).await;
    save(
        &e,
        a,
        json!({ "slug": "shop-m56", "name": "Shop M56", "cod": true, "bank_transfer": true, "bank_bin": "MBBank",
                 "bank_account": "0123456789", "bank_account_name": "NGUYEN VAN A", "published": true,
                 "product_ids": [p2, p1, hidden, no_price] }),
    )
    .await
    .unwrap();
    let limits = OrderLimits::default();
    let mut conn = e.tenant_conn(a).await;

    // Trang công khai: chỉ sản phẩm đang bán và có giá, đúng thứ tự cấu hình; cờ chuyển khoản có.
    let page = shop::public_store(&mut conn, true, "SHOP-M56").await.unwrap();
    assert_eq!(page.products.iter().map(|p| p.id).collect::<Vec<_>>(), vec![p2, p1]);
    assert!(page.payment.cod && page.payment.bank_transfer);
    // Tính năng tắt, sai địa chỉ ⇒ 404 như nhau.
    for r in [
        shop::public_store(&mut conn, false, "shop-m56").await,
        shop::public_store(&mut conn, true, "khac").await,
    ] {
        assert_eq!(msg(r.unwrap_err()), "Không có cửa hàng này.");
    }
    drop(conn);

    // Đơn COD: giá lấy từ danh mục (client gửi giá gian lận thì bỏ qua), sản phẩm ẩn/không giá bị bỏ.
    let body = json!({ "name": "  Trần Thị B ", "phone": "+84 912 345 678", "address": "1 Lê Lợi", "note": "giao giờ hành chính",
        "items": [ { "product_id": p1, "quantity": 2, "price": 1 }, { "product_id": p2, "quantity": 1 },
                   { "product_id": hidden, "quantity": 1 }, { "product_id": no_price, "quantity": 1 }, { "product_id": 999_999, "quantity": 1 } ] });
    let placed = order(&e, &limits, a, "shop-m56", "1.1.1.1", &body).await.unwrap();
    assert_eq!((placed.total, placed.payment_method.as_str()), (600_000, "cod"));
    assert!(placed.payment.is_none());
    assert!(
        placed.code.starts_with("DH-") && placed.code.len() == 9,
        "{}",
        placed.code
    );
    // Khách mới thuộc người phụ trách cấu hình; hồ sơ có ghi chú tạo từ trang và ghi chú đơn; sự kiện `store_order.created`.
    let a_count = |sql: String| {
        let e = &e;
        async move { e.scalar(a, &sql).await }
    };
    assert_eq!(
        a_count("SELECT count(*) FROM contacts WHERE phone = '0912345678'".into()).await,
        1
    );
    assert_eq!(
        a_count("SELECT assigned_to::bigint FROM contacts WHERE phone = '0912345678'".into()).await,
        1
    );
    assert_eq!(
        a_count("SELECT count(*) FROM activities WHERE details->>'source' = 'connector:store'".into()).await,
        1
    );
    let descr: String =
        sqlx::query_scalar("SELECT details->>'description' FROM activities WHERE details->>'source' = 'store'")
            .fetch_one(&mut e.conn(a).await)
            .await
            .unwrap();
    assert_eq!(
        descr,
        format!("Đơn online {} — 600.000đ (Áo thun ×2, Quần jean ×1) · COD", placed.code)
    );
    let ev: Value =
        sqlx::query_scalar("SELECT payload FROM integration_events WHERE event_type = 'store_order.created'")
            .fetch_one(&mut e.conn(a).await)
            .await
            .unwrap();
    assert_eq!(
        (
            ev["order"]["code"].as_str(),
            ev["order"]["total"].as_i64(),
            ev["order"]["contact_assigned_to"].as_i64()
        ),
        (Some(placed.code.as_str()), Some(600_000), Some(1))
    );
    assert_eq!(ev["order"]["items"][0]["name"], "Áo thun");
    let contact_events =
        a_count("SELECT count(*) FROM integration_events WHERE event_type = 'contact.created'".into()).await;
    assert_eq!(contact_events, 1);

    // Đặt lại cùng SĐT: không tạo khách thứ hai.
    order(
        &e,
        &limits,
        a,
        "shop-m56",
        "1.1.1.2",
        &json!({ "name": "B", "phone": "0912345678", "address": "x", "items": [{ "product_id": p1, "quantity": 1 }] }),
    )
    .await
    .unwrap();
    assert_eq!(
        a_count("SELECT count(*) FROM contacts WHERE phone = '0912345678'".into()).await,
        1
    );

    // Chuyển khoản: QR khớp hàm thuần, nội dung = mã đơn, đơn ở trạng thái mới (không tự khớp tiền); không cần địa chỉ.
    let bt = order(&e, &limits, a, "shop-m56", "1.1.1.3", &json!({ "name": "C", "phone": "0987654321", "payment_method": "bank_transfer", "items": [{ "product_id": p2, "quantity": 2 }] }))
        .await
        .unwrap();
    let pay = bt.payment.expect("có QR");
    assert_eq!(
        pay.qr_data,
        vietqr::build("970422", "0123456789", 600_000, &bt.code).unwrap()
    );
    assert_eq!(
        (
            pay.transfer_content.as_str(),
            pay.bank.bank.as_str(),
            pay.bank.account_name.as_deref()
        ),
        (bt.code.as_str(), "MBBank", Some("NGUYEN VAN A"))
    );
    assert!(pay.qr_data.contains(&format!("0809{}", bt.code)) || pay.qr_data.contains(&bt.code));
    assert_eq!(
        a_count(format!(
            "SELECT count(*) FROM store_orders WHERE code = '{}' AND status = 'new'",
            bt.code
        ))
        .await,
        1
    );

    // Kiểm đầu vào.
    let items = json!([{ "product_id": p1, "quantity": 1 }]);
    let cases = [
        (
            json!({ "name": "", "phone": "0912345678", "address": "x", "items": items }),
            "Vui lòng nhập họ tên.",
        ),
        (
            json!({ "name": "A", "phone": "123", "address": "x", "items": items }),
            "Số điện thoại không hợp lệ.",
        ),
        (
            json!({ "name": "A", "phone": "0912345678", "items": items }),
            "Vui lòng nhập địa chỉ giao hàng.",
        ),
        (
            json!({ "name": "A", "phone": "0912345678", "address": "x", "items": [] }),
            "Giỏ hàng trống hoặc sản phẩm không còn bán.",
        ),
        (
            json!({ "name": "A", "phone": "0912345678", "address": "x", "items": [{ "product_id": p1, "quantity": 100 }] }),
            "Giỏ hàng trống hoặc sản phẩm không còn bán.",
        ),
    ];
    for (i, (b, want)) in cases.iter().enumerate() {
        let err = order(&e, &limits, a, "shop-m56", &format!("2.2.2.{i}"), b)
            .await
            .unwrap_err();
        assert_eq!(describe(err), *want);
    }
    // Chuyển khoản dưới 1.000đ; cửa hàng chưa nhận chuyển khoản; không nhận COD.
    let cheap = product(&e, a, "SP5", "Rẻ", Some(500), true).await;
    save(&e, a, json!({ "product_ids": [p1, cheap] })).await.unwrap();
    let err = order(&e, &limits, a, "shop-m56", "3.3.3.1", &json!({ "name": "A", "phone": "0912345678", "payment_method": "bank_transfer", "items": [{ "product_id": cheap, "quantity": 1 }] })).await.unwrap_err();
    assert_eq!(describe(err), "Tổng đơn phải từ 1.000đ tới 10 tỷ để chuyển khoản.");
    save(&e, a, json!({ "bank_transfer": false })).await.unwrap();
    let err = order(
        &e,
        &limits,
        a,
        "shop-m56",
        "3.3.3.2",
        &json!({ "name": "A", "phone": "0912345678", "payment_method": "bank_transfer", "items": items }),
    )
    .await
    .unwrap_err();
    assert_eq!(describe(err), "Cửa hàng chưa nhận chuyển khoản.");
    save(&e, a, json!({ "cod": false, "bank_transfer": true }))
        .await
        .unwrap();
    let err = order(
        &e,
        &limits,
        a,
        "shop-m56",
        "3.3.3.3",
        &json!({ "name": "A", "phone": "0912345678", "address": "x", "items": items }),
    )
    .await
    .unwrap_err();
    assert_eq!(describe(err), "Cửa hàng không nhận thanh toán khi nhận hàng.");

    // Công ty B không thấy gì của A.
    let mut cb = e.tenant_conn(e.b).await;
    assert_eq!(
        msg(shop::public_store(&mut cb, true, "shop-m56").await.unwrap_err()),
        "Không có cửa hàng này."
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn gioi_han_dat_don_tra_cuu_va_trang_thai_don() {
    let e = env().await;
    let a = e.a;
    let p = product(&e, a, "SP1", "Áo", Some(100_000), true).await;
    save(
        &e,
        a,
        json!({ "slug": "shop-gh", "name": "Shop", "published": true, "product_ids": [p] }),
    )
    .await
    .unwrap();
    let limits = OrderLimits::default();
    let item = json!([{ "product_id": p, "quantity": 1 }]);
    let body = |phone: &str| json!({ "name": "K", "phone": phone, "address": "x", "items": item });

    // 5 đơn / 10 phút / IP: đơn thứ 6 ⇒ 429; IP khác vẫn đặt được.
    for i in 0..5 {
        order(
            &e,
            &limits,
            a,
            "shop-gh",
            "9.9.9.9",
            &body(&format!("09000000{:02}", i + 10)),
        )
        .await
        .unwrap();
    }
    let err = order(&e, &limits, a, "shop-gh", "9.9.9.9", &body("0900000099"))
        .await
        .unwrap_err();
    assert!(
        matches!(err, StoreError::RateLimited { retry_after_sec } if retry_after_sec >= 1),
        "{err:?}"
    );
    let first = order(&e, &limits, a, "shop-gh", "8.8.8.8", &body("0900000098"))
        .await
        .unwrap();
    // IP không tin được: khoá theo SĐT, và có trần chung theo peer.
    let k1 = limits
        .client_key(None, "peer-1", &json!({ "phone": "0900 000 097" }))
        .unwrap();
    assert_eq!(k1, "u:phone:0900000097");
    assert_eq!(limits.client_key(Some("1.2.3.4"), "x", &json!({})).unwrap(), "1.2.3.4");
    assert_eq!(limits.client_key(None, "peer-1", &json!({})).unwrap(), "u:phone:none");

    // Khách xem đơn: cần đúng mã + SĐT (mã không phân biệt hoa thường).
    let mut conn = e.tenant_conn(a).await;
    let st = shop::order_status(&mut conn, true, "shop-gh", &first.code.to_lowercase(), "0900 000 098")
        .await
        .unwrap();
    assert_eq!((st.status.as_str(), st.total), ("new", 100_000));
    for (code, phone) in [
        (first.code.as_str(), "0900000001"),
        ("DH-XXXXXX", "0900000098"),
        (first.code.as_str(), ""),
    ] {
        let err = shop::order_status(&mut conn, true, "shop-gh", code, phone)
            .await
            .unwrap_err();
        assert_eq!(msg(err), "Không tìm thấy đơn.");
    }

    // Danh sách: mọi đơn của tổ chức; SĐT che khi `mask_phones` (đường AI).
    let rows = shop::list_orders(&mut conn, false, None, None).await.unwrap();
    assert_eq!(rows.len(), 6);
    assert_eq!(rows[0].customer_phone, "0900000098");
    let masked = shop::list_orders(&mut conn, true, Some("new"), Some("2"))
        .await
        .unwrap();
    assert_eq!(masked.len(), 2);
    assert_eq!(masked[0].customer_phone, "***098");
    assert_eq!(
        shop::list_orders(&mut conn, false, None, Some("0"))
            .await
            .unwrap()
            .len(),
        6
    );

    // Đổi trạng thái: sai giá trị ⇒ 400; cùng trạng thái không ghi sự kiện; sang `paid` ghi thêm `store_order.paid`.
    let id = rows[0].id;
    assert_eq!(
        msg(shop::update_order_status(&mut conn, false, id, "xong")
            .await
            .unwrap_err()),
        "Trạng thái không hợp lệ."
    );
    assert_eq!(
        msg(shop::update_order_status(&mut conn, false, 999_999, "paid")
            .await
            .unwrap_err()),
        "Không có đơn này."
    );
    let same = shop::update_order_status(&mut conn, false, id, "new").await.unwrap();
    assert_eq!(same.status, "new");
    assert_eq!(
        e.scalar(
            a,
            "SELECT count(*) FROM integration_events WHERE event_type = 'store_order.status_changed'"
        )
        .await,
        0
    );
    let paid = shop::update_order_status(&mut conn, false, id, "paid").await.unwrap();
    assert_eq!(paid.status, "paid");
    assert_eq!(
        e.scalar(
            a,
            "SELECT count(*) FROM integration_events WHERE event_type = 'store_order.status_changed'"
        )
        .await,
        1
    );
    assert_eq!(
        e.scalar(
            a,
            "SELECT count(*) FROM integration_events WHERE event_type = 'store_order.paid'"
        )
        .await,
        1
    );
    let ev: Value =
        sqlx::query_scalar("SELECT payload FROM integration_events WHERE event_type = 'store_order.status_changed'")
            .fetch_one(&mut e.conn(a).await)
            .await
            .unwrap();
    assert_eq!(
        (ev["previous_status"].as_str(), ev["order"]["status"].as_str()),
        (Some("new"), Some("paid"))
    );
    // PATCH che SĐT khi `mask_phones`; không còn phát sự kiện khi trạng thái đã đúng (so trạng thái hiện tại).
    let shipped = shop::update_order_status(&mut conn, true, id, "shipped").await.unwrap();
    assert!(shipped.customer_phone.starts_with("***"), "{}", shipped.customer_phone);
    let again = shop::update_order_status(&mut conn, false, id, "shipped")
        .await
        .unwrap();
    assert_eq!(again.customer_phone, "0900000098");
    assert_eq!(
        e.scalar(
            a,
            "SELECT count(*) FROM integration_events WHERE event_type = 'store_order.status_changed'"
        )
        .await,
        2
    );
    shop::update_order_status(&mut conn, false, id, "done").await.unwrap();
    assert_eq!(
        e.scalar(
            a,
            "SELECT count(*) FROM integration_events WHERE event_type = 'store_order.paid'"
        )
        .await,
        1
    );

    // Người phụ trách bị khoá ⇒ khách mới chưa có người phụ trách (không gán cho tài khoản không hoạt động).
    sqlx::query("DELETE FROM org_members WHERE user_id = 1")
        .execute(&mut e.conn(a).await)
        .await
        .unwrap();
    order(&e, &limits, a, "shop-gh", "7.7.7.7", &body("0900000555"))
        .await
        .unwrap();
    assert_eq!(
        e.scalar(
            a,
            "SELECT count(*) FROM contacts WHERE phone = '0900000555' AND assigned_to IS NULL"
        )
        .await,
        1
    );

    // Giá × số lượng tràn i64 ⇒ 400 (không panic).
    let huge = product(&e, a, "SPX", "Tỷ phú", Some(i64::MAX / 50), true).await;
    save(&e, a, json!({ "product_ids": [p, huge] })).await.unwrap();
    let err = order(
        &e,
        &limits,
        a,
        "shop-gh",
        "6.6.6.6",
        &json!({ "name": "K", "phone": "0900000556", "address": "x", "items": [{ "product_id": huge, "quantity": 99 }] }),
    )
    .await
    .unwrap_err();
    assert_eq!(describe(err), "Tổng đơn quá lớn.");
}

/// Gói Free đủ 50 khách (docs/goi-dich-vu.md): đơn của khách mua hàng VẪN được nhận, chỉ không tạo hồ sơ khách mới.
#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn du_tran_khach_cua_goi_van_nhan_don_khong_tao_khach() {
    trinity_db::plans::set_limits_enabled(true);
    let e = env().await;
    let a = e.a;
    let p = product(&e, a, "SPG", "Áo", Some(100_000), true).await;
    save(
        &e,
        a,
        json!({ "slug": "shop-goi", "name": "Shop", "published": true, "product_ids": [p] }),
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO contacts (phone, full_name, updated_at) SELECT '08' || lpad(g::text, 8, '0'), 'Khách', now() FROM generate_series(1, 50) g",
    )
    .execute(&mut e.conn(a).await)
    .await
    .unwrap();
    let item = json!([{ "product_id": p, "quantity": 1 }]);
    let body = json!({ "name": "Khách mới", "phone": "0911222333", "address": "x", "items": item });
    let placed = order(&e, &OrderLimits::default(), a, "shop-goi", "7.7.7.7", &body)
        .await
        .expect("đơn vẫn được nhận khi công ty đủ trần khách");
    assert_eq!(
        e.scalar(a, "SELECT count(*) FROM contacts WHERE deleted_at IS NULL")
            .await,
        50
    );
    assert_eq!(
        e.scalar(a, "SELECT count(*) FROM store_orders WHERE contact_id IS NULL")
            .await,
        1,
        "đơn lưu không gắn khách ({})",
        placed.code
    );
    assert_eq!(
        e.scalar(a, "SELECT count(*) FROM contacts WHERE phone = '0911222333'")
            .await,
        0
    );
}
