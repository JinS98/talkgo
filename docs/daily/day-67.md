# 67일차 — Rules 격리 검증

- 이전: [66일차](day-66.md) / 다음: [68일차](day-68.md)
- 상태: 완료 (2026-12-07)
- 근거: [현재 코드와 Talkgo 기획 차이](../11-talkgo-expansion.md)

## 작업

- 기존 `npm run test:workspace` Emulator 검증으로 초대 수락/철회 및 경합, 비멤버·미인증 수락 거부, 멤버 역할 위조 거부, 워크스페이스/DM 읽기 격리와 멤버 탈퇴 권한을 확인했다.
- `test:storage-rules`를 추가해 본인 경로 외 업로드, 다른 공간 사용자, 클라이언트 검증 상태 위조, 검증 전 읽기를 거부하고, 같은 공간의 검증 완료 파일만 멤버가 읽는 것을 확인했다.
- `test:external-votes`를 추가해 비멤버 링크 관리 거부, 같은 이메일의 다른 링크 중복 제출 경합, 재사용, 철회, 제안 버전 변경을 확인했다.
- 기본 포트가 로컬 `demo-taskgo` Emulator에서 사용 중이라 별도 임시 포트로 테스트했고, 기존 에뮬레이터는 중지하지 않았다. 모두 demo 프로젝트에서만 실행했다.

## 완료 기준

- `npm run test:workspace`, Storage Rules Emulator, 외부 투표 Emulator 검증이 통과했다. Emulator startup 중 Google metadata lookup에 네트워크 경고가 있었지만 세 검증 스크립트는 모두 exit code 0으로 완료했다. 운영 Firebase 리소스는 변경하지 않았다.
