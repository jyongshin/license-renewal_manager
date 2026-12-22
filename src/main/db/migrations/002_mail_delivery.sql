-- S02: automatic retries have their own due time; the original schedule stays intact.
ALTER TABLE RenewalNotice ADD COLUMN retry_at TEXT
    CHECK (datetime(retry_at, '+0 seconds') IS retry_at);
ALTER TABLE RenewalNotice ADD COLUMN failed_to TEXT;

CREATE INDEX renewal_notice_retry_due ON RenewalNotice(retry_at)
    WHERE send_status = '예정' AND retry_at IS NOT NULL;

-- P10: keep sharing separate from displaying the administrator's reminder.
ALTER TABLE AdminAlert ADD COLUMN sales_share_state TEXT
    CHECK (sales_share_state IN ('발송 중', '성공', '실패', '취소'));
ALTER TABLE AdminAlert ADD COLUMN sales_share_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (sales_share_attempts BETWEEN 0 AND 3);
ALTER TABLE AdminAlert ADD COLUMN sales_share_retry_at TEXT
    CHECK (datetime(sales_share_retry_at, '+0 seconds') IS sales_share_retry_at);
