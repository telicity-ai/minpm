# protocol fixtures

실제 클라이언트가 레지스트리에 보내는 요청과 기대 응답을 캡처해 둔다. 구현은 이 fixture를 기준으로 맞춘다.

| 디렉터리     | 내용                                                                 |
| ------------ | -------------------------------------------------------------------- |
| `publish/`   | `npm publish` PUT 본문 (manifest + base64 `_attachments`), 헤더      |
| `packument/` | full / abbreviated(`application/vnd.npm.install-v1+json`) 응답 예시  |
| `requests/`  | npm·pnpm·Yarn Modern·Bun이 보내는 경로, `Accept`, scoped 이름 인코딩 |

토큰, 실제 hostname 등 민감한 값은 캡처 후 반드시 치환한다.
