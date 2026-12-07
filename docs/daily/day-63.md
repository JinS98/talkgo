# 63일차 — 첨부파일 경계

- 이전: [62일차](day-62.md) / 다음: [64일차](day-64.md)
- 상태: 완료 (2026-12-07)
- 근거: [현재 코드와 Talkgo 기획 차이](../11-talkgo-expansion.md)

## 작업

- Storage Rules에서 워크스페이스 멤버의 본인 경로 업로드만 허용하고, PDF·PNG·JPEG·TXT·CSV MIME과 10MB 크기를 제한한다. 수정·목록 권한과 클라이언트의 검증 상태 위조를 막는다.
- Storage finalize Function이 파일 서명/UTF-8을 확인해 MIME 위장 파일을 삭제하고, 검증 완료 전까지 Storage 읽기를 격리한다. 검증 성공 후 같은 공간 멤버가 파일을 읽을 수 있다.
- 24시간 넘게 검증되지 않은 업로드를 정리하는 예약 함수를 추가했다. 현재는 업로더용 UI/다운로드 링크와 안티바이러스 검사는 제공하지 않는다. 서명 확인은 악성코드 무해성을 보장하지 않는다.

## 완료 기준

- `firebase.json`에 Storage 규칙과 Emulator 포트를 등록했다. `npm run typecheck` 및 `git diff --check` 통과. Storage Emulator의 권한/파일 서명/만료 정리 경로는 실행하지 않았다.
