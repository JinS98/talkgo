# 43일차 — 채팅 전송 구조 검증

- 이전: [42일차](day-42.md) / 다음: [44일차](day-44.md)
- 상태: 완료 (2026-11-30, 로컬 검증·결정)
- 근거: [현재 코드와 Talkgo 기획 차이](../11-talkgo-expansion.md)

## 작업

- 현 Socket.IO와 Firestore 구독 대안의 지연·읽기비용·권한·전환 절차 검증.
- 기존 업무용 동작·데이터 접근 범위를 확인하며 해당 기능의 서버 검증과 화면 상태를 함께 갱신한다.

## 완료 기준

- 단일 메시지 쓰기 경로와 롤백 시점을 결정.
- 관련 권한·오류·재시도 경로를 검증하고 결과를 이 문서에 기록한다.

## 결과

- [채팅 전송 경로 결정](../13-chat-transport-decision.md): 현재 Socket.IO 서버의 Firestore 트랜잭션을 유일한 메시지 쓰기 경로로 유지한다. Firestore 구독은 동일 저장 결과를 받는 **읽기 대안**으로만 비교했다. 운영 전환과 이중 쓰기는 실행하지 않았다.
- `npm run benchmark:chat-transport`: 로컬 Auth·Firestore 에뮬레이터에서 12개 메시지의 ACK·Socket 전달·Firestore 리스너 전달을 측정했다. 전부 한 번만 저장됐고, 외부 계정의 룸·읽기 접근과 클라이언트 직접 쓰기가 거부됐다. 동일 ID 재시도는 두 번째 전파를 만들지 않았다. 수치와 읽기비용 모델, 전환·롤백 조건은 결정 문서에 기록했다.
- 42일차부터 로그인 후 홈으로 들어가므로 실시간 채팅·멤버 프로필 브라우저 테스트가 채팅으로 이동한 뒤 연결 상태를 확인하게 갱신했다.
- `npm run test:socket`, `npm run test:live-chat`, `npm run test:member-profile` 통과. Socket 인증·룸 권한·트랜잭션 저장·중복 요청·ACK를 확인했고, 두 브라우저에서 실시간 대화·재접속·업무·캘린더·멤버 프로필 경로를 확인했다. `npm run lint`, `npm run typecheck`, `git diff --check`도 통과했다.
