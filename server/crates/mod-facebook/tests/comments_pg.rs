//! Bình luận Fanpage và luật tự động trên Postgres thật (`public` đã migrate bằng Prisma) với máy chủ giả Graph (wiremock; M49).
//!
//! Chạy: `TEST_DATABASE_URL=postgresql://$USER@localhost:5432/trinity_<tên> cargo test -p mod-facebook --test comments_pg -- --ignored`
//! Dữ liệu mang tiền tố `m49`, tự dọn. Pool chỉ 1 kết nối: nếu mã giữ kết nối khi gọi Graph hoặc xin kết nối thứ hai trong lúc
//! đang giữ một, test sẽ treo rồi hết hạn chờ.

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::Utc;
use mod_facebook::comments::{self, CommentCtx, CommentReply, DryRunInput, ListQuery};
use mod_facebook::config::Env;
use mod_facebook::graph::GraphClient;
use mod_facebook::ingest::FacebookIngest;
use mod_facebook::webhook::EntryProcessor;
use serde_json::{Value, json};
use sqlx::PgConnection;
use trinity_db::{CompanyRef, Db, DbConfig};
use trinity_integrations::webhooks::secret::{encrypt_secret, load_secret_key};
use wiremock::matchers::{body_string_contains, header, method, path, path_regex};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn serial() -> &'static tokio::sync::Mutex<()> {
    static S: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    S.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn env_for(graph_base: &str) -> Env {
    let base = graph_base.to_owned();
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

async fn count(c: &mut PgConnection, sql: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut *c)
        .await
        .unwrap()
}

async fn one_i32(c: &mut PgConnection, sql: &str) -> i32 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut *c)
        .await
        .unwrap()
}

async fn clean(c: &mut PgConnection) {
    exec(
        c,
        "DELETE FROM integration_events WHERE payload::text LIKE '%m49%' OR payload->>'origin' = 'facebook_comment'",
    )
    .await;
    exec(c, "DELETE FROM facebook_comments WHERE page_id LIKE 'm49%'").await;
    exec(c, "DELETE FROM facebook_messages WHERE mid LIKE 'm49.%'").await;
    exec(c, "DELETE FROM facebook_comment_rules WHERE name LIKE 'm49%'").await;
    exec(c, "DELETE FROM facebook_conversations WHERE page_id LIKE 'm49%'").await;
    exec(c, "DELETE FROM facebook_pages WHERE page_id LIKE 'm49%'").await;
    exec(
        c,
        "DELETE FROM activities WHERE metadata->>'facebook_page_id' LIKE 'm49%'",
    )
    .await;
    exec(
        c,
        "DELETE FROM contacts WHERE phone IN ('0912490001', '0912490002') OR full_name LIKE 'm49%'",
    )
    .await;
    exec(
        c,
        "DELETE FROM notification_logs WHERE action_url = '/inbox?kenh=tuong-tac'",
    )
    .await;
    exec(c, "DELETE FROM setting_options WHERE value LIKE 'm49%'").await;
    exec(
        c,
        "DELETE FROM notification_logs WHERE recipient_id IN (SELECT id FROM users WHERE email LIKE 'm49%@test.local')",
    )
    .await;
    exec(c, "DELETE FROM social_media_assets WHERE key LIKE 'm49/%'").await;
    exec(c, "DELETE FROM users WHERE email LIKE 'm49%@test.local'").await;
}

fn comment(page: &str, cid: &str, post: &str, from: &str, text: &str) -> Value {
    json!({ "id": page, "changes": [{ "field": "feed", "value": {
        "item": "comment", "verb": "add", "comment_id": cid, "post_id": post, "parent_id": post,
        "from": { "id": from, "name": format!("m49 {from}") }, "message": text, "created_time": 1_800_000_000
    } }] })
}

fn rule_body(v: Value) -> serde_json::Map<String, Value> {
    comments::validate_rule_body(&v).unwrap()
}

#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn binh_luan_luat_tu_dong_va_tra_loi_tay() {
    let _g = serial().lock().await;
    let _ = rustls::crypto::ring::default_provider().install_default();
    let url = std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL");
    let mut cfg = DbConfig::new(url);
    cfg.pool_size = 1;
    cfg.acquire_timeout = Duration::from_secs(3);
    let db = Db::connect(&cfg).await.expect("nối DB");
    let company = CompanyRef::DEFAULT;
    let server = MockServer::start().await;
    let env = env_for(&server.uri());
    let key = load_secret_key(&|k: &str| env(k)).unwrap();

    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
    let user = one_i32(&mut c, "INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m49a@test.local', 'x', 'M49', 'active', now()) RETURNING id").await;
    let src = one_i32(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm49_fb', 'Facebook', now()) RETURNING id").await;
    sqlx::query(
        "INSERT INTO facebook_pages (page_id, name, token_enc, subscribed, token_status, is_active, default_assignee_id, contact_source_id, connected_by, updated_at) \
         VALUES ('m49p', 'Quán M49', $1, true, 'active', true, $2, $3, $2, now())",
    )
    .bind(encrypt_secret("PTOKEN", &key))
    .bind(user)
    .bind(src)
    .execute(&mut *c)
    .await
    .unwrap();

    // Luật 1 (chạy thật): từ khoá "giá" ⇒ trả lời công khai + nhắn riêng + ẩn khi có SĐT. Luật 2 (thử): "thử".
    let r1 = comments::create_rule(
        &mut c,
        &rule_body(json!({
            "name": "m49 giá", "keywords": ["giá"], "public_replies": ["Chào {ten}!"], "private_reply": "Em gửi giá cho {ten}",
            "hide_if_phone": true, "mode": "live"
        })),
        user,
    )
    .await
    .unwrap();
    assert_eq!((r1.mode.as_str(), r1.once_per_user, r1.is_active), ("live", true, true));
    let r2 = comments::create_rule(
        &mut c,
        &rule_body(json!({ "name": "m49 thử", "keywords": ["thử"], "public_replies": ["x"] })),
        user,
    )
    .await
    .unwrap();
    assert_eq!(r2.mode, "test", "mặc định chế độ thử");
    drop(c); // pool chỉ 1 kết nối: trả lại trước khi gọi mô-đun

    // Graph giả: trả lời công khai, nhắn riêng (trả PSID), ẩn bình luận.
    let ok = |b: Value| ResponseTemplate::new(200).set_body_json(b);
    Mock::given(method("POST"))
        .and(path_regex(r"^/v25\.0/m49c\d+/comments$"))
        .and(header("authorization", "Bearer PTOKEN"))
        .respond_with(ok(json!({ "id": "m49reply" })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v25.0/m49p/messages"))
        .respond_with(ok(json!({ "recipient_id": "m49psid", "message_id": "m49.mid1" })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path_regex(r"^/v25\.0/m49c\d+$"))
        .respond_with(ok(json!({ "success": true })))
        .mount(&server)
        .await;

    let env2 = env.clone();
    let ingest = FacebookIngest::new(
        db.clone(),
        env.clone(),
        Arc::new(move |_| GraphClient::new(env2.clone(), Arc::new(|_| {}))),
    );

    // ── Bình luận khớp luật 1, có SĐT: trả lời + nhắn riêng + ẩn, khách mới có SĐT ──
    let first = comment("m49p", "m49c1", "m49p_1", "u1", "Cho em hỏi giá, sđt 0912 490 001");
    assert_eq!(ingest.process(company, std::slice::from_ref(&first)).await.unwrap(), 1);
    // Meta gửi lại cùng `comment_id` ⇒ không tạo thêm, không gọi Graph lần nữa.
    assert_eq!(ingest.process(company, &[first]).await.unwrap(), 0);
    // Bình luận của chính Page ⇒ bỏ qua.
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c0", "m49p_1", "m49p", "giá")])
            .await
            .unwrap(),
        0
    );
    // Cùng người, cùng bài, cùng luật ⇒ bỏ qua (mỗi người một lần mỗi bài).
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c2", "m49p_1", "u1", "giá nữa nhé")])
            .await
            .unwrap(),
        1
    );
    // Luật chế độ thử: chỉ ghi lại.
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c3", "m49p_1", "u2", "thử xem")])
            .await
            .unwrap(),
        1
    );
    // Không khớp luật nào ⇒ `received`, vẫn tạo khách (biết người bình luận).
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c4", "m49p_1", "u3", "đẹp quá")])
            .await
            .unwrap(),
        1
    );
    // Page chưa nối ⇒ bỏ qua.
    assert_eq!(
        ingest
            .process(company, &[comment("m49x", "m49c9", "m49x_1", "u1", "giá")])
            .await
            .unwrap(),
        0
    );

    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    assert_eq!(
        count(&mut c, "SELECT count(*) FROM facebook_comments WHERE page_id = 'm49p'").await,
        4
    );
    assert_eq!(count(&mut c, "SELECT count(*) FROM facebook_comments WHERE comment_id = 'm49c1' AND status = 'done' AND hidden AND phone = '0912490001' AND rule_id IS NOT NULL AND contact_id IS NOT NULL AND actions->'public_reply'->>'id' = 'm49reply' AND actions->'private_reply'->>'message_id' = 'm49.mid1' AND actions->'public_reply'->>'text' = 'Chào m49 u1!'").await, 1);
    assert_eq!(
        count(
            &mut c,
            "SELECT count(*) FROM facebook_comments WHERE comment_id = 'm49c2' AND status = 'skipped'"
        )
        .await,
        1
    );
    assert_eq!(count(&mut c, "SELECT count(*) FROM facebook_comments WHERE comment_id = 'm49c3' AND status = 'test' AND NOT hidden AND actions->'public_reply'->>'id' IS NULL").await, 1);
    assert_eq!(count(&mut c, "SELECT count(*) FROM facebook_comments WHERE comment_id = 'm49c4' AND status = 'received' AND rule_id IS NULL AND contact_id IS NOT NULL").await, 1);
    // Khách có SĐT từ bình luận, hội thoại Messenger tạo sẵn gắn đúng khách + tin ra của Page.
    assert_eq!(
        count(
            &mut c,
            "SELECT count(*) FROM contacts WHERE phone = '0912490001' AND full_name = 'm49 u1'"
        )
        .await,
        1
    );
    assert_eq!(count(&mut c, "SELECT count(*) FROM facebook_conversations v JOIN contacts k ON k.id = v.contact_id WHERE v.page_id = 'm49p' AND v.psid = 'm49psid' AND k.phone = '0912490001'").await, 1);
    assert_eq!(
        count(
            &mut c,
            "SELECT count(*) FROM facebook_messages WHERE mid = 'm49.mid1' AND direction = 'out'"
        )
        .await,
        1
    );
    // Sự kiện: mỗi bình luận mới một `facebook.comment_received`; tin ra của nhắn riêng một `messenger.message_sent`.
    assert_eq!(count(&mut c, "SELECT count(*) FROM integration_events WHERE event_type = 'facebook.comment_received' AND payload->>'page_id' = 'm49p'").await, 4);
    assert_eq!(count(&mut c, "SELECT count(*) FROM integration_events WHERE event_type = 'messenger.message_sent' AND payload->>'origin' = 'comment_reply'").await, 1);
    assert_eq!(count(&mut c, "SELECT count(*) FROM activities WHERE metadata->>'facebook_page_id' = 'm49p' AND details->>'source' = 'facebook_comment'").await, 4);
    // Chuông cho người nhận mặc định của Page.
    assert!(count(&mut c, "SELECT count(*) FROM notification_logs WHERE event_type = 'facebook.comment_received' AND action_url = '/inbox?kenh=tuong-tac'").await >= 4);

    // ── Danh sách: chưa trả lời = test + received (done/skipped đã tính là trả lời) ──
    // created_time cố định (1_800_000_000) nên "bây giờ" của test bám theo nó, không theo đồng hồ máy.
    let now = chrono::DateTime::<Utc>::from_timestamp(1_800_000_000 + 3600, 0).unwrap();
    let all = comments::list_comments(&mut c, &ListQuery::from_params(None, None, None), now)
        .await
        .unwrap();
    assert_eq!(all.len(), 4);
    assert_eq!(all[0]["id"], json!(all[0]["id"].as_str().unwrap()), "id là chuỗi");
    let open = comments::list_comments(&mut c, &ListQuery::from_params(Some("50"), None, Some("1")), now)
        .await
        .unwrap();
    let mut ids: Vec<&str> = open.iter().map(|v| v["post_url"].as_str().unwrap()).collect();
    ids.dedup();
    assert_eq!(open.len(), 2);
    assert!(open.iter().all(|v| v["answered"] == json!(false)));
    let done = comments::list_comments(&mut c, &ListQuery::from_params(None, Some("done"), None), now)
        .await
        .unwrap();
    assert_eq!(done.len(), 1);
    assert_eq!(done[0]["page_name"], "Quán M49");
    assert_eq!(done[0]["rule_name"], "m49 giá");
    assert_eq!(done[0]["can_private_reply"], json!(false), "đã nhắn riêng rồi");
    let m49c4 = open
        .iter()
        .find(|v| v["status"] == "received")
        .expect("bình luận received")
        .clone();
    drop(c);

    // ── Trả lời tay: công khai (đổi received ⇒ replied), rồi nhắn riêng một lần; lần hai bị từ chối ──
    let graph = GraphClient::new(env.clone(), Arc::new(|_| {}));
    let ctx = CommentCtx {
        db: &db,
        env: &env,
        graph: &graph,
        guard: None,
        company,
    };
    let id = m49c4["id"].as_str().unwrap().to_owned();
    let reply = |text: &str, mode: &str| CommentReply {
        text: text.to_owned(),
        mode: mode.to_owned(),
    };
    let r = comments::reply_manually(&ctx, &id, &reply(" Cảm ơn bạn ", "public"), Some(user), now)
        .await
        .unwrap();
    assert_eq!(
        (r["status"].as_str(), r["answered"].as_bool()),
        (Some("replied"), Some(true))
    );
    assert_eq!(r["actions"]["manual"][0]["text"], "Cảm ơn bạn");
    assert_eq!(r["actions"]["manual"][0]["id"], "m49reply");
    let r = comments::reply_manually(&ctx, &id, &reply("Nhắn riêng nhé", "private"), Some(user), now)
        .await
        .unwrap();
    assert_eq!(r["actions"]["manual"].as_array().unwrap().len(), 2);
    let again = comments::reply_manually(&ctx, &id, &reply("lần hai", "private"), Some(user), now).await;
    assert!(again.is_err(), "Facebook chỉ cho nhắn riêng một lần mỗi bình luận");
    // Quá 7 ngày: nhắn riêng bị từ chối, công khai vẫn được.
    let late = now + chrono::Duration::days(8);
    let c3 = open.iter().find(|v| v["status"] == "test").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        comments::reply_manually(&ctx, &c3, &reply("x", "private"), None, late)
            .await
            .is_err()
    );
    assert!(
        comments::reply_manually(&ctx, &c3, &reply("x", "public"), None, late)
            .await
            .is_ok()
    );
    // id không phải số ⇒ 404; nội dung trống ⇒ 400.
    assert!(
        comments::reply_manually(&ctx, "abc", &reply("x", "public"), None, now)
            .await
            .is_err()
    );
    assert!(
        comments::reply_manually(&ctx, &id, &reply("   ", "public"), None, now)
            .await
            .is_err()
    );

    // ── Luật: thử luật, sửa, xoá ──
    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    let dry = comments::dry_run(
        &mut c,
        &DryRunInput::from_json(&json!({ "message": "xin giá 0912 490 002", "page_id": "m49p", "from_name": "Lan" }))
            .unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(dry["matched_rule"]["name"], "m49 giá");
    assert_eq!(dry["phone_found"], "0912490002");
    assert_eq!(dry["actions"]["public_reply"]["text"], "Chào Lan!");
    assert_eq!(dry["actions"]["hide"], json!({}));
    assert_eq!(
        count(&mut c, "SELECT count(*) FROM facebook_comments WHERE page_id = 'm49p'").await,
        4,
        "không ghi gì"
    );
    let upd = comments::update_rule(
        &mut c,
        r1.id,
        &rule_body(json!({ "is_active": false, "position": 5, "private_reply": null })),
    )
    .await
    .unwrap();
    assert_eq!((upd.is_active, upd.position, upd.private_reply), (false, 5, None));
    assert_eq!(upd.name, "m49 giá", "trường không gửi giữ nguyên");
    let dry = comments::dry_run(
        &mut c,
        &DryRunInput::from_json(&json!({ "message": "xin giá", "page_id": "m49p" })).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(dry["matched_rule"], Value::Null, "luật tắt không khớp");
    assert!(
        comments::update_rule(&mut c, 2_000_000_000, &rule_body(json!({ "name": "x" })))
            .await
            .is_err(),
        "không thấy luật ⇒ 404"
    );
    assert!(
        comments::update_rule(&mut c, r1.id, &rule_body(json!({ "name": null })))
            .await
            .is_err()
    );
    assert_eq!(
        comments::list_rules(&mut c)
            .await
            .unwrap()
            .iter()
            .filter(|r| r.name.starts_with("m49"))
            .count(),
        2
    );
    comments::delete_rule(&mut c, r1.id).await.unwrap();
    comments::delete_rule(&mut c, r2.id).await.unwrap();
    assert!(comments::delete_rule(&mut c, r2.id).await.is_err());
    // Bình luận đã xử lý giữ nguyên sau khi xoá luật.
    assert_eq!(
        count(&mut c, "SELECT count(*) FROM facebook_comments WHERE page_id = 'm49p'").await,
        4
    );
    clean(&mut c).await;
}

/// Luật kèm ảnh/video (issue #749): ảnh dưới bình luận qua URL công khai có chữ ký; nhắn riêng chữ + video ⇒ chữ đi Private Reply,
/// video chờ tới khi khách nhắn lại rồi gửi qua Send API đúng một lần; chỉ video ⇒ video là tin nhắn riêng.
#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn luat_kem_anh_video() {
    let _g = serial().lock().await;
    let _ = rustls::crypto::ring::default_provider().install_default();
    let url = std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL");
    let mut cfg = DbConfig::new(url);
    cfg.pool_size = 1;
    cfg.acquire_timeout = Duration::from_secs(3);
    let db = Db::connect(&cfg).await.expect("nối DB");
    let company = CompanyRef::DEFAULT;
    let server = MockServer::start().await;
    let inner = env_for(&server.uri());
    let env: Env = Arc::new(move |k| match k {
        "JWT_SECRET" => Some("m49-bi-mat".into()),
        "INTEGRATIONS_PUBLIC_BASE_URL" => Some("https://crm.m49.test".into()),
        _ => inner(k),
    });
    let key = load_secret_key(&|k: &str| env(k)).unwrap();

    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
    let user = one_i32(&mut c, "INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m49m@test.local', 'x', 'M49', 'active', now()) RETURNING id").await;
    let src = one_i32(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm49_fb2', 'Facebook', now()) RETURNING id").await;
    sqlx::query(
        "INSERT INTO facebook_pages (page_id, name, token_enc, subscribed, token_status, is_active, default_assignee_id, contact_source_id, connected_by, updated_at) \
         VALUES ('m49p', 'Quán M49', $1, true, 'active', true, $2, $3, $2, now())",
    )
    .bind(encrypt_secret("PTOKEN", &key))
    .bind(user)
    .bind(src)
    .execute(&mut *c)
    .await
    .unwrap();
    exec(
        &mut c,
        &format!(
            "INSERT INTO social_media_assets (key, type, content_type, size, name, uploaded_by) VALUES \
             ('m49/menu.png', 'image', 'image/png', 10, 'menu.png', {user}), ('m49/clip.mp4', 'video', 'video/mp4', 10, 'clip.mp4', {user}), \
             ('m49/an.png', 'image', 'image/png', 10, 'an.png', {user})"
        ),
    )
    .await;
    exec(
        &mut c,
        "UPDATE social_media_assets SET hidden_at = now() WHERE key = 'm49/an.png'",
    )
    .await;

    // Video ở trả lời công khai, tệp lạ, tệp đã ẩn ⇒ 400.
    for bad in [
        json!({ "name": "m49 x", "public_reply_media": "m49/clip.mp4" }),
        json!({ "name": "m49 x", "private_reply_media": "m49/khong-co.png" }),
        json!({ "name": "m49 x", "private_reply_media": "m49/an.png" }),
    ] {
        assert!(comments::create_rule(&mut c, &rule_body(bad), user).await.is_err());
    }
    let r1 = comments::create_rule(
        &mut c,
        &rule_body(json!({
            "name": "m49 menu", "keywords": ["menu"], "public_replies": ["Gửi {ten} menu"], "public_reply_media": "m49/menu.png",
            "private_reply": "Chào {ten}", "private_reply_media": "m49/clip.mp4", "once_per_user": false, "mode": "live"
        })),
        user,
    )
    .await
    .unwrap();
    let pm = r1.public_reply_media.as_ref().unwrap().0.clone();
    assert_eq!(
        (pm["key"].as_str(), pm["type"].as_str(), pm["name"].as_str()),
        (Some("m49/menu.png"), Some("image"), Some("menu.png"))
    );
    assert_eq!(r1.private_reply_media.as_ref().unwrap().0["type"], "video");
    let r2 = comments::create_rule(
        &mut c,
        &rule_body(
            json!({ "name": "m49 clip", "keywords": ["clip"], "private_reply_media": "m49/clip.mp4", "mode": "live" }),
        ),
        user,
    )
    .await
    .unwrap();
    // Bỏ tệp bằng null.
    let r3 = comments::update_rule(&mut c, r1.id, &rule_body(json!({ "public_reply_media": null })))
        .await
        .unwrap();
    assert!(r3.public_reply_media.is_none());
    let r1 = comments::update_rule(
        &mut c,
        r1.id,
        &rule_body(json!({ "public_reply_media": "m49/menu.png" })),
    )
    .await
    .unwrap();
    assert!(r1.public_reply_media.is_some());
    drop(c);

    let ok = |b: Value| ResponseTemplate::new(200).set_body_json(b);
    Mock::given(method("POST"))
        .and(path("/v25.0/m49c1/comments"))
        .and(body_string_contains("https://crm.m49.test/api/v1/social/media-link/"))
        .and(body_string_contains("Gửi m49 u1 menu"))
        .respond_with(ok(json!({ "id": "m49reply" })))
        .expect(1)
        .mount(&server)
        .await;
    // Chữ nhắn riêng (bình luận 1) và video là tin nhắn riêng (bình luận 2).
    Mock::given(method("POST"))
        .and(path("/v25.0/m49p/messages"))
        .and(body_string_contains("Chào m49 u1"))
        .respond_with(ok(json!({ "recipient_id": "m49psid", "message_id": "m49.km1" })))
        .expect(2)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v25.0/m49p/messages"))
        .and(body_string_contains("\"comment_id\":\"m49c2\""))
        .and(body_string_contains("\"type\":\"video\""))
        .respond_with(ok(json!({ "recipient_id": "m49psid2", "message_id": "m49.km2" })))
        .expect(1)
        .mount(&server)
        .await;
    // Video gửi sau khi khách nhắn lại: đúng một lần dù Meta gửi lại webhook.
    Mock::given(method("POST"))
        .and(path("/v25.0/me/messages"))
        .and(body_string_contains("\"id\":\"m49psid\""))
        .and(body_string_contains("tep.mp4"))
        .respond_with(ok(json!({ "recipient_id": "m49psid", "message_id": "m49.km3" })))
        .expect(1)
        .mount(&server)
        .await;

    let env2 = env.clone();
    let ingest = FacebookIngest::new(
        db.clone(),
        env.clone(),
        Arc::new(move |_| GraphClient::new(env2.clone(), Arc::new(|_| {}))),
    );
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c1", "m49p_1", "u1", "xin menu")])
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c2", "m49p_1", "u2", "xem clip")])
            .await
            .unwrap(),
        1
    );

    // Cùng người bình luận bài khác (luật áp mọi bài) ⇒ thêm một tệp chờ cùng key: khách nhắn lại chỉ nhận video MỘT lần.
    Mock::given(method("POST"))
        .and(path("/v25.0/m49c5/comments"))
        .respond_with(ok(json!({ "id": "m49reply5" })))
        .mount(&server)
        .await;
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c5", "m49p_2", "u1", "menu nữa")])
            .await
            .unwrap(),
        1
    );
    // Facebook từ chối ảnh ⇒ vẫn trả lời bằng chữ, lỗi ảnh ghi riêng.
    Mock::given(method("POST"))
        .and(path("/v25.0/m49c6/comments"))
        .and(body_string_contains("attachment_url"))
        .respond_with(
            ResponseTemplate::new(400).set_body_json(json!({ "error": { "message": "bad image", "code": 100 } })),
        )
        .with_priority(1)
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v25.0/m49c6/comments"))
        .respond_with(ok(json!({ "id": "m49reply6" })))
        .expect(1)
        .mount(&server)
        .await;
    assert_eq!(
        ingest
            .process(company, &[comment("m49p", "m49c6", "m49p_1", "u6", "menu")])
            .await
            .unwrap(),
        1
    );

    let actions = |cid: &'static str| {
        let db = db.clone();
        async move {
            let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
            let t: String = sqlx::query_scalar("SELECT actions::text FROM facebook_comments WHERE comment_id = $1")
                .bind(cid)
                .fetch_one(&mut *c)
                .await
                .unwrap();
            serde_json::from_str::<Value>(&t).unwrap()
        }
    };
    let a1 = actions("m49c1").await;
    assert_eq!(a1["public_reply"]["id"], "m49reply");
    assert_eq!(a1["public_reply"]["media"]["key"], "m49/menu.png");
    assert_eq!(a1["private_reply"]["media_status"], "pending");
    assert_eq!(a1["private_reply"]["psid"], "m49psid");
    let a2 = actions("m49c2").await;
    assert_eq!(a2["private_reply"]["message_id"], "m49.km2");
    assert!(
        a2["private_reply"].get("media_status").is_none(),
        "chỉ tệp ⇒ tệp là tin nhắn riêng, không chờ"
    );
    let preview: String = {
        let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
        sqlx::query_scalar(
            "SELECT last_message_preview FROM facebook_conversations WHERE page_id = 'm49p' AND psid = 'm49psid2'",
        )
        .fetch_one(&mut *c)
        .await
        .unwrap()
    };
    assert_eq!(preview, "[Video]");

    // Khách nhắn lại ⇒ gửi video chờ; Meta gửi lại cùng tin ⇒ không gửi lần hai.
    let msg = json!({ "id": "m49p", "messaging": [{
        "sender": { "id": "m49psid" }, "recipient": { "id": "m49p" }, "timestamp": 1_800_000_100_000_i64,
        "message": { "mid": "m49.kin1", "text": "ok" }
    }] });
    ingest.process(company, std::slice::from_ref(&msg)).await.unwrap();
    ingest.process(company, &[msg]).await.unwrap();
    let a1 = actions("m49c1").await;
    assert_eq!(a1["private_reply"]["media_status"], "sent");
    assert_eq!(
        actions("m49c5").await["private_reply"]["media_status"],
        "sent",
        "cùng tệp: ghi đã gửi, không gửi lại"
    );
    let a6 = actions("m49c6").await;
    assert_eq!(a6["public_reply"]["id"], "m49reply6");
    assert!(a6["public_reply"]["media_error"].is_string());
    assert!(a1["private_reply"]["media_error"].is_null());

    // Tệp «sending» bị bỏ dở quá 10 phút ⇒ lần khách nhắn sau giành lại và gửi; luật chuyển chạy thử ⇒ tệp chờ bị huỷ, không gửi.
    for (u, psid, n) in [("u3", "m49psid3", 1_u64), ("u4", "m49psid4", 0)] {
        Mock::given(method("POST"))
            .and(path("/v25.0/m49p/messages"))
            .and(body_string_contains(format!("Chào m49 {u}")))
            .respond_with(ok(json!({ "recipient_id": psid, "message_id": format!("m49.k{u}") })))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/v25.0/me/messages"))
            .and(body_string_contains(format!("\"id\":\"{psid}\"")))
            .respond_with(ok(json!({ "recipient_id": psid, "message_id": format!("m49.ks{u}") })))
            .expect(n)
            .mount(&server)
            .await;
    }
    Mock::given(method("POST"))
        .and(path_regex(r"^/v25\.0/m49c[34]/comments$"))
        .respond_with(ok(json!({ "id": "m49reply2" })))
        .mount(&server)
        .await;
    let inbound = |psid: &str, mid: &str| {
        json!({ "id": "m49p", "messaging": [{
            "sender": { "id": psid }, "recipient": { "id": "m49p" }, "timestamp": 1_800_000_200_000_i64,
            "message": { "mid": mid, "text": "ok" }
        }] })
    };
    for (cid, u) in [("m49c3", "u3"), ("m49c4", "u4")] {
        assert_eq!(
            ingest
                .process(company, &[comment("m49p", cid, "m49p_1", u, "menu đâu")])
                .await
                .unwrap(),
            1
        );
    }
    {
        let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
        exec(&mut c, "UPDATE facebook_comments SET actions = jsonb_set(jsonb_set(actions, '{private_reply,media_status}', '\"sending\"'), '{private_reply,media_claimed_at}', '\"2000-01-01T00:00:00Z\"') WHERE comment_id = 'm49c3'").await;
        comments::update_rule(&mut c, r1.id, &rule_body(json!({ "mode": "test" })))
            .await
            .unwrap();
    }
    ingest
        .process(company, &[inbound("m49psid3", "m49.kin3")])
        .await
        .unwrap();
    ingest
        .process(company, &[inbound("m49psid4", "m49.kin4")])
        .await
        .unwrap();
    // c3 gửi khi luật đã sang thử ⇒ cũng huỷ; bật lại chạy thật rồi giành lại tệp «sending» cũ.
    let a3 = actions("m49c3").await;
    assert_eq!(a3["private_reply"]["media_status"], "cancelled");
    let a4 = actions("m49c4").await;
    assert_eq!(a4["private_reply"]["media_status"], "cancelled");
    assert!(
        a4["private_reply"]["media_error"]
            .as_str()
            .unwrap()
            .contains("chạy thử")
    );
    {
        let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
        comments::update_rule(&mut c, r1.id, &rule_body(json!({ "mode": "live" })))
            .await
            .unwrap();
        exec(&mut c, "UPDATE facebook_comments SET actions = jsonb_set(jsonb_set(actions, '{private_reply,media_status}', '\"sending\"'), '{private_reply,media_claimed_at}', '\"2000-01-01T00:00:00Z\"') WHERE comment_id = 'm49c3'").await;
        // Đang «sending» mới giành (chưa quá 10 phút) ⇒ không giành.
        exec(&mut c, "UPDATE facebook_comments SET actions = jsonb_set(jsonb_set(actions, '{private_reply,media_status}', '\"sending\"'), '{private_reply,media_claimed_at}', to_jsonb(now())) WHERE comment_id = 'm49c4'").await;
    }
    ingest
        .process(company, &[inbound("m49psid3", "m49.kin5")])
        .await
        .unwrap();
    ingest
        .process(company, &[inbound("m49psid4", "m49.kin6")])
        .await
        .unwrap();
    assert_eq!(actions("m49c3").await["private_reply"]["media_status"], "sent");
    assert_eq!(actions("m49c4").await["private_reply"]["media_status"], "sending");
    // Quá 7 ngày khách không nhắn lại ⇒ hết hạn, không treo «chờ».
    {
        let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
        exec(&mut c, "UPDATE facebook_comments SET created_at = now() - interval '8 days', actions = jsonb_set(actions, '{private_reply,media_status}', '\"pending\"') WHERE comment_id = 'm49c4'").await;
    }
    ingest
        .process(company, &[inbound("m49psid3", "m49.kin7")])
        .await
        .unwrap();
    let a4 = actions("m49c4").await;
    assert_eq!(a4["private_reply"]["media_status"], "cancelled");
    assert!(a4["private_reply"]["media_error"].as_str().unwrap().contains("7 ngày"));

    // Tệp bị ẩn khỏi thư viện: lưu phần khác của luật vẫn được; video > 25 MB không gắn được vào nhắn riêng.
    {
        let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
        exec(
            &mut c,
            "UPDATE social_media_assets SET hidden_at = now() WHERE key = 'm49/menu.png'",
        )
        .await;
        let r = comments::update_rule(
            &mut c,
            r1.id,
            &rule_body(json!({ "name": "m49 menu 2", "public_reply_media": "m49/menu.png", "private_reply_media": "m49/clip.mp4" })),
        )
        .await
        .unwrap();
        assert_eq!(r.public_reply_media.unwrap().0["key"], "m49/menu.png");
        exec(&mut c, &format!("INSERT INTO social_media_assets (key, type, content_type, size, name, uploaded_by) VALUES ('m49/lon.mp4', 'video', 'video/mp4', 30000000, 'lon.mp4', {user})")).await;
        assert!(
            comments::update_rule(
                &mut c,
                r1.id,
                &rule_body(json!({ "private_reply_media": "m49/lon.mp4" }))
            )
            .await
            .is_err()
        );
    }

    // Link trong body trỏ đúng route công khai, ký đúng tệp.
    let sent = server.received_requests().await.unwrap();
    let body = sent
        .iter()
        .find(|r| r.url.path() == "/v25.0/m49c1/comments")
        .map(|r| String::from_utf8_lossy(&r.body).to_string())
        .unwrap();
    let v: Value = serde_json::from_str(&body).unwrap();
    let link = v["attachment_url"].as_str().unwrap();
    let token = link
        .strip_prefix("https://crm.m49.test/api/v1/social/media-link/")
        .unwrap()
        .split('/')
        .next()
        .unwrap();
    let m = mod_facebook::media_link::verify_media_link("m49-bi-mat", token, Utc::now().timestamp_millis()).unwrap();
    assert_eq!((m.key.as_str(), m.content_type.as_str()), ("m49/menu.png", "image/png"));

    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    comments::delete_rule(&mut c, r1.id).await.unwrap();
    comments::delete_rule(&mut c, r2.id).await.unwrap();
    clean(&mut c).await;
}
