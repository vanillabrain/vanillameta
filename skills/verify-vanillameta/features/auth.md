# Authentication and session

## Sub-features
Login with userId/password, token issuance and refresh, logout, invalid credentials rejected, sign-up.

## How to get to it (user POV)
Open /login, enter credentials, submit. A signed-out visit to any app page also lands there. Sign out
under `계정 메뉴` > `로그아웃` > `확인`. New accounts register at /signup while
`GET /v1/access/signup-mode` returns `open`, or `invite` with an invitation code. `closed` takes no new accounts.

## Driving it with Playwright
POST /v1/login/signin with {"userId":"guest","password":"Admin!@12"} and assert accessToken exists. UI: fill the two labeled fields and click Login.

- Refresh: `POST /v1/user/get-access-token` with the httpOnly `jwt_re` cookie returns a new
  `accessToken`. In the UI, run `localStorage.setItem('accessToken', JSON.stringify('invalid'))` and
  reload: the page stays signed in and stores a new one. A value that is not JSON signs the user out instead.
- Sign-out: `POST /v1/login/signout` returns 201 and a refresh with the same cookie then returns 401.
- Rejections: a wrong password returns 401 and shows `ID 또는 비밀번호가 일치하지 않습니다.`. A password that
  breaks the format rule shows an alert at the bottom of the page and sends no request.

## Gotchas
Organization, sign-in limit and refresh-cookie rules are in the [skill's Gotchas](../SKILL.md#gotchas).
`127.0.0.1:3000` and `localhost:3000` are different browser origins, and the page calls the API on its own
loopback name. The local API accepts both, but login UI must distinguish a transport/CORS failure from a
401. Verify a successful sign-in with the observed 201 response and stored token at `127.0.0.1:3000`.

