# Contributing

Thanks for helping with consc.app.

## Setup

```bash
npm install
npm test
npm run build
```

Node.js 22 or newer is required.

## Pull requests

1. Branch from `main`.
2. Keep secrets out of the diff. Do not commit `.env`, `DATABASE_URL`, or `CHALLENGE_SECRET`.
3. Run `npm test` and `npm run build`.
4. Describe the change and how you checked it.

`main` is protected. Changes land through a pull request after CI passes.

## Security

Do not open a public issue for a vulnerability. Use GitHub private vulnerability reporting on this repository.
