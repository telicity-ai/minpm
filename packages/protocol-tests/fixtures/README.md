# protocol fixtures

Requests that real clients send to the registry, and the expected responses, captured here. The implementation is checked against these fixtures.

| Directory    | Contents                                                                          |
| ------------ | --------------------------------------------------------------------------------- |
| `publish/`   | `npm publish` PUT body (manifest + base64 `_attachments`), headers                |
| `packument/` | Example full and abbreviated (`application/vnd.npm.install-v1+json`) responses    |
| `requests/`  | Paths, `Accept`, and scoped-name encoding sent by npm, pnpm, Yarn Modern, and Bun |

Replace sensitive values such as tokens and real hostnames after capture.
