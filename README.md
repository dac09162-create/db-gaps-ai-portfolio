# DB GAPS 투자 검토 앱

이 앱은 제12회 DB GAPS 투자대회용 로컬 포트폴리오 대시보드입니다.

## 실행

```powershell
cd C:\Users\dac09\Documents\Codex\2026-05-31\files-mentioned-by-the-user-12
C:\Users\dac09\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe server.mjs
```

브라우저에서 `http://localhost:4173`을 열면 됩니다.

## 포함 기능

- 투자계획서 기준 초기 비중 표시
- ETF 현재가 조회 및 계획서 기준 매수 수량 계산
- 매수가, 수량, 날짜 입력 후 평가손익과 수익률 계산
- 대회 자산군/세부자산 상한 점검
- 하루 한 번 투자 검토 생성
- Claude 또는 OpenAI API 키 입력 시 AI 검토, 없을 때는 로컬 규칙 기반 검토
