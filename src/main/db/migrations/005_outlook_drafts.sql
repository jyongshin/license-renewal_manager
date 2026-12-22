-- N07: Outlook(클래식) 방식은 메일을 보내지 않고 관리자 임시 보관함에 초안을 만든다.
-- 발송 이력의 상태에 '초안 생성', '발송 확인', '초안 삭제됨'을 더한다. CHECK를 바꾸려면 표를 새로 만들어 옮긴다.
-- 이 파일은 외래 키 검사를 끈 트랜잭션 안에서 실행되고, 커밋 전에 foreign_key_check로 확인한다.

CREATE TABLE RenewalNotice_new (
    id INTEGER PRIMARY KEY,
    term_id INTEGER NOT NULL REFERENCES ContractTerm(id),
    notice_type TEXT NOT NULL CHECK (notice_type IN ('D-30 안내', 'D-15 리마인드', 'D-10 알림')),
    scheduled_date TEXT NOT NULL CHECK (date(scheduled_date, '+0 days') IS scheduled_date),
    sent_at TEXT CHECK (datetime(sent_at, '+0 seconds') IS sent_at),
    sent_to TEXT,
    sent_cc TEXT,
    -- N07: 초안 생성 = 임시 보관함에 초안이 있음, 발송 확인 = 보낸 편지함에서 찾음,
    --      초안 삭제됨 = 보내지 않은 채 Outlook에서 지워짐
    send_status TEXT NOT NULL DEFAULT '예정'
        CHECK (send_status IN ('예정', '발송 중', '성공', '실패', '취소', '건너뜀', '초안 생성', '발송 확인', '초안 삭제됨')),
    is_delayed INTEGER NOT NULL DEFAULT 0 CHECK (is_delayed IN (0, 1)),
    fail_reason TEXT,
    retry_of_id INTEGER,
    retry_at TEXT CHECK (datetime(retry_at, '+0 seconds') IS retry_at),
    failed_to TEXT,
    CHECK (retry_of_id IS NULL OR retry_of_id <> id),
    UNIQUE (id, term_id),
    UNIQUE (id, term_id, notice_type),
    FOREIGN KEY (retry_of_id, term_id, notice_type) REFERENCES RenewalNotice(id, term_id, notice_type)
) STRICT;

INSERT INTO RenewalNotice_new (id, term_id, notice_type, scheduled_date, sent_at, sent_to, sent_cc, send_status,
    is_delayed, fail_reason, retry_of_id, retry_at, failed_to)
SELECT id, term_id, notice_type, scheduled_date, sent_at, sent_to, sent_cc, send_status,
    is_delayed, fail_reason, retry_of_id, retry_at, failed_to
FROM RenewalNotice;

DROP TABLE RenewalNotice;
ALTER TABLE RenewalNotice_new RENAME TO RenewalNotice;

-- P07, P10, P15: 회차·단계별 원본 일정은 한 건이다. 수동 재발송은 원본을 참조한다.
CREATE UNIQUE INDEX renewal_notice_one_original_per_stage
    ON RenewalNotice(term_id, notice_type) WHERE retry_of_id IS NULL;
CREATE INDEX renewal_notice_due ON RenewalNotice(scheduled_date) WHERE send_status = '예정';
-- S02: automatic retries have their own due time; the original schedule stays intact.
CREATE INDEX renewal_notice_retry_due ON RenewalNotice(retry_at)
    WHERE send_status = '예정' AND retry_at IS NOT NULL;

-- N07: 프로그램이 만든 Outlook 초안. draft_key는 초안에 넣은 식별값이며, 보낸 편지함의 메일과 짝을 짓는 데 쓴다.
-- 고객 메일과 D-10 알림은 발송 이력(notice_id)에, D-15 사전 공유는 관리자 알림(AdminAlert)에 연결한다.
CREATE TABLE OutlookDraft (
    id INTEGER PRIMARY KEY,
    draft_key TEXT NOT NULL UNIQUE,
    notice_id INTEGER REFERENCES RenewalNotice(id),
    kind TEXT NOT NULL CHECK (kind IN ('D-30 안내', 'D-15 리마인드', 'D-10 알림', 'D-15 사전 공유')),
    account TEXT NOT NULL,
    recipient TEXT NOT NULL,
    cc TEXT,
    subject TEXT NOT NULL,
    created_at TEXT NOT NULL CHECK (datetime(created_at, '+0 seconds') IS created_at),
    state TEXT NOT NULL DEFAULT '초안 생성' CHECK (state IN ('초안 생성', '발송 확인', '초안 삭제됨')),
    sent_at TEXT CHECK (datetime(sent_at, '+0 seconds') IS sent_at),
    checked_at TEXT CHECK (datetime(checked_at, '+0 seconds') IS checked_at),
    CHECK ((kind = 'D-15 사전 공유') = (notice_id IS NULL)),
    CHECK ((state = '발송 확인') = (sent_at IS NOT NULL))
) STRICT;

-- N07: 같은 회차·단계의 초안은 한 번만 만든다.
CREATE UNIQUE INDEX outlook_draft_one_per_notice ON OutlookDraft(notice_id) WHERE notice_id IS NOT NULL;
CREATE INDEX outlook_draft_open ON OutlookDraft(state) WHERE state = '초안 생성';

ALTER TABLE AdminAlert ADD COLUMN outlook_draft_id INTEGER REFERENCES OutlookDraft(id);
