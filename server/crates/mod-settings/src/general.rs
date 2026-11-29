//! Âm báo chung: dòng `settings` `notification_sound_id` (`settings.service.ts`). Danh sách phòng ban đã bỏ (migration 0038).

use serde::Serialize;
use sqlx::PgConnection;
use trinity_kernel::error::{AppError, HttpError};

use crate::{read_setting, write_setting};

const KEY_SOUND: &str = "notification_sound_id";

/// Id âm báo hợp lệ (khớp `NOTIFICATION_SOUNDS` của web).
pub const SOUND_IDS: [&str; 12] = [
    "beep",
    "ding-dong",
    "chime",
    "tri-tone",
    "pop",
    "sweep",
    "bell",
    "harp",
    "water-drop",
    "soft-bell",
    "upbeat",
    "power-up",
];
pub const DEFAULT_SOUND_ID: &str = "beep";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Sound {
    pub sound_id: String,
}

/// `GET /settings/notification-sound`: giá trị rác hoặc lỗi đọc ⇒ mặc định (không chặn giao diện).
pub async fn get_notification_sound(conn: &mut PgConnection) -> Sound {
    let stored = read_setting(conn, KEY_SOUND).await.ok().flatten();
    let sound_id = stored
        .filter(|s| SOUND_IDS.contains(&s.as_str()))
        .unwrap_or_else(|| DEFAULT_SOUND_ID.to_owned());
    Sound { sound_id }
}

pub async fn update_notification_sound(
    conn: &mut PgConnection,
    sound_id: &str,
    user_id: i32,
) -> Result<Sound, AppError> {
    if !SOUND_IDS.contains(&sound_id) {
        return Err(
            HttpError::bad_request(format!("sound_id không hợp lệ. Cho phép: {}", SOUND_IDS.join(", "))).into(),
        );
    }
    write_setting(conn, KEY_SOUND, sound_id, Some(user_id))
        .await
        .map_err(|_| AppError::from(HttpError::new(500, "Không cập nhật được âm báo thông báo")))?;
    tracing::info!("Notification sound updated by user {user_id}: {sound_id}");
    Ok(Sound {
        sound_id: sound_id.to_owned(),
    })
}
