//! Tìm bài của Fanpage trên Postgres thật + máy chủ giả Graph (wiremock): quét tối đa 100 bài qua phân trang, lọc theo chữ
//! không phân biệt hoa thường/dấu, lỗi Graph ⇒ 422/502 có câu tiếng Việt, Page ngắt ⇒ 400, Page lạ ⇒ 404.
//!
//! Chạy: `TEST_DATABASE_URL=postgresql://$USER@localhost:5432/trinity_<tên> cargo test -p mod-facebook --test post_search_pg -- --ignored`
//! Dữ liệu mang tiền tố `m60`, tự dọn. Pool chỉ 1 kết nối: giữ kết nối khi gọi Graph sẽ làm test treo rồi hết hạn chờ.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mod_facebook::config::Env;
use mod_facebook::graph::GraphClient;
use mod_facebook::post_search::{self, PageKey, PostSearch};
use serde_json::{Value, json};
use sqlx::PgConnection;
use trinity_db::{CompanyRef, Db, DbConfig};
use trinity_integrations::webhooks::secret::{encrypt_secret, load_secret_key};
use wiremock::matchers::{header, method, path, query_param, query_param_is_missing};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn env_for(base: &str) -> Env {
    let base = base.to_owned();
    let key = STANDARD.encode([7_u8; 32]);
    Arc::new(move |k| match k {
        "INTEGRATIONS_SECRET_KEY" => Some(key.clone()),
        "FACEBOOK_APP_ID" => Some("123".into()),
        "FACEBOOK_APP_SECRET" => Some("shh".into()),
        "FACEBOOK_GRAPH_BASE_URL" => Some(base.clone()),
        _ => None,
    })
}

async fn exec(c: &mut PgConnection, sql: &str) {
    sqlx::query(sqlx::AssertSqlSafe(sql.to_owned()))
        .execute(&mut *c)
        .await
        .unwrap();
}

async fn clean(c: &mut PgConnection) {
    exec(c, "DELETE FROM facebook_pages WHERE page_id LIKE 'm60%'").await;
    exec(c, "DELETE FROM setting_options WHERE value LIKE 'm60%'").await;
    exec(c, "DELETE FROM users WHERE email LIKE 'm60%@test.local'").await;
}

fn post(i: usize, msg: &str) -> Value {
    json!({ "id": format!("m60a_{i}"), "message": msg, "created_time": "2026-11-01T00:00:00+0000",
            "permalink_url": format!("https://www.facebook.com/m60a/posts/{i}"), "full_picture": "https://img/x.jpg" })
}

fn err_of(e: trinity_kernel::error::AppError) -> (u16, String) {
    let (s, b) = e.response(true);
    (s, serde_json::to_string(&b.message).unwrap())
}

#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn tim_bai_cua_fanpage() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let url = std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL");
    let mut cfg = DbConfig::new(url);
    cfg.pool_size = 1;
    cfg.acquire_timeout = Duration::from_secs(3);
    let db = Db::connect(&cfg).await.expect("nối DB");
    let company = CompanyRef::DEFAULT;
    let server = MockServer::start().await;
    let env = env_for(&server.uri());
    let graph = GraphClient::new(env.clone(), Arc::new(|_| {}));
    let search = |key: PageKey<'static>, p: PostSearch| {
        let (db, env, graph) = (db.clone(), env.clone(), graph.clone());
        async move { post_search::search(&db, &env, &graph, company, key, &p).await }
    };
    let key = load_secret_key(&|k: &str| env(k)).unwrap();

    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
    let user: i32 = sqlx::query_scalar("INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m60a@test.local', 'x', 'M60', 'active', now()) RETURNING id")
        .fetch_one(&mut *c).await.unwrap();
    let src: i32 = sqlx::query_scalar("INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm60_fb', 'Facebook', now()) RETURNING id")
        .fetch_one(&mut *c).await.unwrap();
    let mut ids = Vec::new();
    for (pid, enc, active) in [
        ("m60a", encrypt_secret("PTOKEN", &key), true),
        ("m60off", String::new(), false),
        ("m60perm", encrypt_secret("PTOKEN", &key), true),
        ("m60bad", encrypt_secret("PTOKEN", &key), true),
        ("m60loop", encrypt_secret("PTOKEN", &key), true),
        ("m60dup", encrypt_secret("PTOKEN", &key), true),
    ] {
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO facebook_pages (page_id, name, token_enc, subscribed, token_status, is_active, default_assignee_id, contact_source_id, connected_by, updated_at) \
             VALUES ($1, $1, $2, true, 'active', $3, $4, $5, $4, now()) RETURNING id",
        )
        .bind(pid).bind(enc).bind(active).bind(user).bind(src)
        .fetch_one(&mut *c).await.unwrap();
        ids.push(id);
    }
    drop(c); // pool chỉ 1 kết nối: trả lại trước khi gọi mô-đun
    let (a, off, perm, bad, looping, dup) = (ids[0], ids[1], ids[2], ids[3], ids[4], ids[5]);

    // Trang 1 (50 bài, còn trang sau) + trang 2 (còn 10 bài, hết): quét 60 bài, lọc ở máy chủ.
    let page1: Vec<Value> = (0..50)
        .map(|i| {
            post(
                i,
                if i % 10 == 3 {
                    "KHUYẾN MÃI cuối tuần"
                } else {
                    "bài thường"
                },
            )
        })
        .collect();
    Mock::given(method("GET"))
        .and(path("/v25.0/m60a/published_posts"))
        .and(header("authorization", "Bearer PTOKEN"))
        .and(query_param("limit", "50"))
        .and(query_param_is_missing("after"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": page1, "paging": { "cursors": { "after": "C2" }, "next": "https://x/next" } })))
        .mount(&server)
        .await;
    let page2: Vec<Value> = (50..60)
        .map(|i| post(i, if i == 55 { "khuyen mai Tết" } else { "bài khác" }))
        .collect();
    Mock::given(method("GET"))
        .and(path("/v25.0/m60a/published_posts"))
        .and(query_param("after", "C2"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({ "data": page2, "paging": { "cursors": { "after": "C3" } } })),
        )
        .mount(&server)
        .await;

    let q = |q: &str, l: &str| PostSearch::from_params(Some(q), Some(l)).unwrap();
    let r = search(PageKey::Id(a), q("khuyến mãi", "50")).await.unwrap();
    assert_eq!(
        (r.scanned, r.has_more, r.data.len()),
        (60, false, 6),
        "5 bài ở trang 1 + 1 bài trang 2"
    );
    assert_eq!(r.data[0].id, "m60a_3");
    assert_eq!(r.data[5].id, "m60a_55");
    assert_eq!(r.data[0].picture_url.as_deref(), Some("https://img/x.jpg"));
    // Cắt theo limit; q rỗng = bài mới nhất.
    // Đủ bài khớp ngay trang 1 ⇒ dừng quét sớm (không gọi trang 2) nhưng vẫn báo còn bài.
    let r2 = search(PageKey::Id(a), q("khuyen mai", "2")).await.unwrap();
    assert_eq!((r2.data.len(), r2.scanned, r2.has_more), (2, 50, true));
    let all = search(PageKey::Id(a), q("", "50")).await.unwrap();
    assert_eq!((all.data.len(), all.scanned, all.has_more), (50, 50, true));

    // Facebook thiếu quyền ⇒ 422, token hết hạn ⇒ 422 và đánh dấu Page; lỗi khác ⇒ 502; đều có câu tiếng Việt, không 500.
    Mock::given(method("GET"))
        .and(path("/v25.0/m60perm/published_posts"))
        .respond_with(
            ResponseTemplate::new(403)
                .set_body_json(json!({ "error": { "message": "x", "type": "OAuthException", "code": 10 } })),
        )
        .mount(&server)
        .await;
    let (s, m) = err_of(search(PageKey::Id(perm), q("a", "5")).await.unwrap_err());
    assert_eq!(s, 422, "{m}");
    assert!(m.contains("chưa có quyền"), "{m}");
    Mock::given(method("GET"))
        .and(path("/v25.0/m60bad/published_posts"))
        .respond_with(
            ResponseTemplate::new(500)
                .set_body_json(json!({ "error": { "message": "boom", "type": "GraphMethodException", "code": 2 } })),
        )
        .mount(&server)
        .await;
    let (s, m) = err_of(search(PageKey::Id(bad), q("a", "5")).await.unwrap_err());
    assert_eq!(s, 502, "{m}");
    assert!(m.contains("Facebook báo"), "{m}");

    // Facebook trả trang rỗng mà vẫn có `paging.next`: dừng sau vài lượt gọi (không lặp vô hạn), không báo còn bài.
    Mock::given(method("GET"))
        .and(path("/v25.0/m60loop/published_posts"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({ "data": [], "paging": { "cursors": { "after": "Z" }, "next": "https://x/n" } })),
        )
        .expect(3)
        .mount(&server)
        .await;
    let r = search(PageKey::Id(looping), q("", "5")).await.unwrap();
    assert_eq!(
        (r.scanned, r.has_more, r.data.len()),
        (0, true, 0),
        "hết lượt gọi mà Facebook vẫn báo còn"
    );

    // Phân trang theo thời gian (next chỉ có until/__paging_token), hai trang lặp bài ở mép ⇒ khử trùng theo id, giữ thứ tự.
    let dpost = |i: usize| json!({ "id": format!("m60dup_{i}"), "message": "bài" });
    Mock::given(method("GET"))
        .and(path("/v25.0/m60dup/published_posts"))
        .and(query_param_is_missing("until"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": (0..50).map(dpost).collect::<Vec<_>>(),
            "paging": { "next": "https://graph.facebook.com/m60dup/published_posts?until=1700&__paging_token=enc_1" } })))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v25.0/m60dup/published_posts"))
        .and(query_param("until", "1700"))
        .and(query_param("__paging_token", "enc_1"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({ "data": (48..58).map(dpost).collect::<Vec<_>>() })),
        )
        .mount(&server)
        .await;
    let r = search(PageKey::Id(dup), q("", "100")).await.unwrap();
    assert_eq!((r.scanned, r.has_more, r.data.len()), (58, false, 58));
    let ids: Vec<&str> = r.data.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(
        (ids[47], ids[48], ids[49], ids[57]),
        ("m60dup_47", "m60dup_48", "m60dup_49", "m60dup_57")
    );

    // Page ngắt ⇒ 400; Page lạ ⇒ 404.
    assert_eq!(err_of(search(PageKey::Id(off), q("a", "5")).await.unwrap_err()).0, 400);
    assert_eq!(
        err_of(search(PageKey::Id(2_147_483_000), q("a", "5")).await.unwrap_err()).0,
        404
    );

    // Tra theo id của Facebook (tool AI): cùng kết quả; Page ngắt hoặc không có ⇒ 400.
    let by_fb = search(PageKey::FacebookId("m60a"), q("khuyen mai", "50"))
        .await
        .unwrap();
    assert_eq!(by_fb.data.len(), 6);
    for fb in ["m60off", "m60-khong-co"] {
        assert_eq!(
            err_of(search(PageKey::FacebookId(fb), q("a", "5")).await.unwrap_err()).0,
            400,
            "{fb}"
        );
    }

    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
}
