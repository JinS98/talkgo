# 65일차 — 운영 차단·감사

- 이전: [64일차](day-64.md) / 다음: [66일차](day-66.md)
- 상태: 완료 (2026-12-07)
- 근거: [현재 코드와 Talkgo 기획 차이](../11-talkgo-expansion.md)

## 작업

- `system/runtimeFlags`의 `features`/`incidentMode`를 서버에서 확인한다. 기본 설정이 없으면 기존 기능을 허용한다.
- AI 제안·장소 추천·외부 투표·업로드·푸시를 개별로 끌 수 있고, incident mode는 이 외부/고비용 경로를 일괄 차단한다. 일반 채팅, 수동 업무·회의, 캘린더 조회는 계속 사용할 수 있다.
- 운영 설정 조회·변경 callable은 `talkgoOpsAdmin === true` Auth custom claim만 허용한다. 변경과 감사 로그는 같은 Firestore transaction에 기록한다. 규칙의 기본 deny로 클라이언트 직접 변경은 불가하다.
- 운영 권한은 기본 부여하지 않는다. 프로젝트 운영자가 ADC가 설정된 환경에서 `node functions/scripts/set-ops-admin.mjs <Firebase Auth UID> grant`로 부여하고, `revoke`로 회수한다. claim 변경 후 사용자 재로그인이 필요하다.

## 완료 기준

- 서버 feature flag와 incident mode 복구 경로, 최소 권한, 감사 로그를 구현했다. `npm run typecheck` 통과. 배포된 프로젝트에서 실제 Auth claim·중단/복구 경로 검증은 실행하지 않았다.
