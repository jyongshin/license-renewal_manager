-- N06: 메일은 기본으로 끈다. 이 버전으로 업데이트하면 기존에 자동 발송을 켜 둔 PC도
-- 고객 메일과 영업담당자 내부 메일 스위치를 모두 끈다. 예전 단일 스위치(enabled)는 지운다.
UPDATE AppSetting
SET value = json_set(
    json_remove(value, '$.enabled'),
    '$.customerEnabled', json('false'),
    '$.internalEnabled', json('false'),
    '$.customerEnabledAt', json('null'),
    '$.internalEnabledAt', json('null')
)
WHERE key = 'mail.configuration';
