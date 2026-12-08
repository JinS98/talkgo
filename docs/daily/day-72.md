# 72일차 — 문서 업로드·검증

- 이전: [71일차](day-71.md) / 다음: [73일차](day-73.md)
- 상태: 부분 완료 (서버 검사·Storage Rules Emulator, 2026-12-08)
- 근거: [현재 코드와 Talkgo 기획 차이](../11-talkgo-expansion.md)

## 작업

- PDF/DOCX/XLSX/CSV/TXT/PNG/JPG 권한·형식·10MB 가안·임시 저장.
- 기존 업무용 동작·데이터 접근 범위를 확인하며 해당 기능의 서버 검증과 화면 상태를 함께 갱신한다.
- 워크스페이스 문서함에서 업로드 요청을 만들고 원본 파일을 검증 대기 상태로 저장한다. 완료 전에는 다운로드를 허용하지 않는다.
- 서버에서 업로드 flag, 회원 권한, 파일명·확장자·MIME·크기, PDF/이미지 서명, UTF-8 텍스트를 확인한다.
- DOCX/XLSX ZIP을 검사해 암호화·매크로·경로 traversal·symlink·비정상 압축·엔트리/해제 크기 초과를 거부한다.
- 업로드 요청 수와 실제 업로드 바이트에 별도 일/공간/전역 한도를 적용한다.

## 완료 기준

- 암호화·매크로·압축 폭탄·권한 없는 파일 거부.
- 관련 권한·오류·재시도 경로를 검증하고 결과를 이 문서에 기록한다.

## 검증 결과

- 지원 형식: PDF, DOCX, XLSX, CSV, TXT, PNG, JPG/JPEG. 최대 파일 크기는 10MB이며, OOXML ZIP은 최대 500개 엔트리·엔트리당 20MB·전체 50MB 해제 상한과 압축 비율 제한을 적용한다.
- 분리 Firestore/Storage Emulator에서 멤버의 보류 문서 경로 업로드, 다른 경로·멤버·공간의 업로드 거부, 검증 전 읽기 거부, 검증 완료 파일의 멤버 읽기를 확인했다.
- 검증 fixture에서 올바른 PDF/DOCX/XLSX 통과와 잘못된 시그니처, 암호화 ZIP, 매크로 파일, 압축 폭탄, NUL/잘못된 UTF-8 거부를 확인했다. 비멤버·파일명/확장자 불일치 업로드 요청도 거부했다.
- `npm run typecheck`, `npm run build:web`, `npm run build:functions`, 변경 화면 파일 ESLint 통과.
- Storage finalize Cloud Function과 실제 업로드·다운로드의 단일 end-to-end 실행은 하지 않았다. 서버 검증 helper와 Storage Rules를 각각 Emulator에서 확인했다.
