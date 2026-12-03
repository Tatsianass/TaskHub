import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { hashToken } from '../src/auth/tokens.js';
import { SESSION_RENEW_AFTER_MS, SESSION_TTL_MS, sessionsRepo } from '../src/repos/sessions.js';
import type { Db } from '../src/db/connection.js';
import { createTestDb, makeBirthday, makeTask, startApp } from './helpers.js';

let testDb: Awaited<ReturnType<typeof createTestDb>>;
let db: Db;
let app: Awaited<ReturnType<typeof startApp>>;

before(async () => {
  testDb = await createTestDb();
  db = testDb.pool;
  app = await startApp(db);
});

after(async () => {
  await app.close();
  await testDb.drop();
});

let counter = 0;
function uniqueEmail() {
  counter += 1;
  return `user${counter}@example.com`;
}

const PASSWORD = 's3cret-pass';

async function register(email = uniqueEmail(), password = PASSWORD) {
  const res = await app.request('POST', '/auth/register', { body: { email, password } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { token: string; user: { id: string; email: string } };
}

describe('POST /auth/register', () => {
  test('201 { token, user } and stores the account in the users table (R1.1, R2.1)', async () => {
    const email = uniqueEmail();
    const { token, user } = await register(email);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(Object.keys(user).sort(), ['email', 'free', 'id']);
    assert.equal(user.email, email);

    const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [user.id]);
    assert.equal(rows[0]?.email, email);
    assert.equal(JSON.stringify(rows[0]).includes(PASSWORD), false);
  });

  test('normalizes email: trim + lowercase (R1.3)', async () => {
    const { user } = await register('  New.User@Example.COM ');
    assert.equal(user.email, 'new.user@example.com');
  });

  const empty: [string, unknown][] = [
    ['empty email', { email: '', password: PASSWORD }],
    ['whitespace email', { email: '   ', password: PASSWORD }],
    ['empty password', { email: 'x@example.com', password: '' }],
    ['missing fields', {}],
    ['non-string fields', { email: 42, password: ['a'] }],
    ['no body', undefined],
  ];
  for (const [name, body] of empty) {
    test(`${name} -> 400 ENTER_EMAIL_PASSWORD (R1.5)`, async () => {
      const res = await app.request('POST', '/auth/register', { body });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error: 'ENTER_EMAIL_PASSWORD' });
    });
  }

  test('password of 7 chars -> 400 PASSWORD_TOO_SHORT, 8 chars ok (R1.6)', async () => {
    const res = await app.request('POST', '/auth/register', {
      body: { email: uniqueEmail(), password: '1234567' },
    });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'PASSWORD_TOO_SHORT' });
    await register(uniqueEmail(), '12345678');
  });

  for (const [name, email] of [
    ['no @', 'a'],
    ['no domain dot', 'a@b'],
    ['space inside', 'a b@c.io'],
    ['too long', `${'e'.repeat(300_000)}@x.io`],
    ['NUL character', 'a\u0000@x.io'],
  ] as const) {
    test(`${name} email -> 400 INVALID_EMAIL, never a 500`, async () => {
      const res = await app.request('POST', '/auth/register', { body: { email, password: PASSWORD } });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error: 'INVALID_EMAIL' });
    });
  }

  test('a 254-character email is still accepted', async () => {
    const email = `${'e'.repeat(254 - '@x.io'.length)}@x.io`;
    assert.equal(email.length, 254);
    await register(email);
  });

  test('already registered email (any case/whitespace) -> 409 EMAIL_TAKEN (R1.4)', async () => {
    const email = uniqueEmail();
    await register(email);
    const res = await app.request('POST', '/auth/register', {
      body: { email: ` ${email.toUpperCase()} `, password: PASSWORD },
    });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: 'EMAIL_TAKEN' });
  });
});

describe('POST /auth/login', () => {
  test('200 { token, user } with a new session token (R2.1)', async () => {
    const registered = await register();
    const res = await app.request('POST', '/auth/login', {
      body: { email: registered.user.email, password: PASSWORD },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.user, registered.user);
    assert.match(res.body.token, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(res.body.token, registered.token);
  });

  test('" Foo@Bar.com " and "foo@bar.com" are the same account (R1.3)', async () => {
    const registered = await register(' Foo@Bar.com ');
    const res = await app.request('POST', '/auth/login', {
      body: { email: 'foo@bar.com', password: PASSWORD },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.id, registered.user.id);
  });

  test('an email that cannot exist -> 400 INVALID_EMAIL instead of a database error', async () => {
    for (const email of ['a\u0000@x.io', `${'e'.repeat(300_000)}@x.io`]) {
      const res = await app.request('POST', '/auth/login', { body: { email, password: PASSWORD } });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error: 'INVALID_EMAIL' });
    }
  });

  test('an older account with an odd (non-address) email can still sign in', async () => {
    await db.query(
      `INSERT INTO users (id, email, password_hash, password_salt, password_params, created_at)
       VALUES ('odd-user', 'oddname', 'x', 'x', '{"N":16384,"r":8,"p":1,"keylen":64}', 1)`,
    );
    const res = await app.request('POST', '/auth/login', { body: { email: 'oddname', password: PASSWORD } });
    assert.equal(res.status, 401); // reached the password check, not rejected as malformed
  });

  test('empty credentials -> 400 ENTER_EMAIL_PASSWORD', async () => {
    const res = await app.request('POST', '/auth/login', { body: { email: 'a@b.c', password: '' } });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'ENTER_EMAIL_PASSWORD' });
  });

  test('unknown email and wrong password give the same answer, so addresses cannot be probed', async () => {
    const { user } = await register();
    const unknown = await app.request('POST', '/auth/login', { body: { email: uniqueEmail(), password: PASSWORD } });
    const wrong = await app.request('POST', '/auth/login', { body: { email: user.email, password: 'not-the-one' } });
    assert.equal(unknown.status, 401);
    assert.deepEqual(unknown.body, { error: 'INVALID_CREDENTIALS' });
    assert.deepEqual([wrong.status, wrong.body], [unknown.status, unknown.body]);
  });

  test('unknown email -> 401 INVALID_CREDENTIALS (R2.7)', async () => {
    const res = await app.request('POST', '/auth/login', {
      body: { email: 'nobody@example.com', password: PASSWORD },
    });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'INVALID_CREDENTIALS' });
  });

  test('wrong password -> 401 INVALID_CREDENTIALS (R2.7)', async () => {
    const { user } = await register();
    const res = await app.request('POST', '/auth/login', {
      body: { email: user.email, password: `${PASSWORD}x` },
    });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'INVALID_CREDENTIALS' });
  });
});

describe('GET /auth/me', () => {
  test('register -> me works', async () => {
    const { token, user } = await register();
    const res = await app.request('GET', '/auth/me', { token });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { user });
  });

  test('no Authorization header -> 401 UNAUTHORIZED', async () => {
    const res = await app.request('GET', '/auth/me');
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'UNAUTHORIZED' });
  });

  test('malformed Authorization header -> 401 UNAUTHORIZED', async () => {
    const { token } = await register();
    for (const header of [token, `Basic ${token}`, 'Bearer', 'Bearer a b']) {
      const res = await fetch(`${app.baseUrl}/auth/me`, { headers: { Authorization: header } });
      assert.equal(res.status, 401, header);
      assert.deepEqual(await res.json(), { error: 'UNAUTHORIZED' });
    }
  });

  test('scheme is case-insensitive', async () => {
    const { token } = await register();
    const res = await fetch(`${app.baseUrl}/auth/me`, { headers: { Authorization: `bearer ${token}` } });
    assert.equal(res.status, 200);
  });

  test('unknown token -> 401 UNAUTHORIZED', async () => {
    const res = await app.request('GET', '/auth/me', { token: 'A'.repeat(43) });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'UNAUTHORIZED' });
  });

  test('expired token -> 401 SESSION_EXPIRED, then UNAUTHORIZED once removed (R2.3)', async () => {
    const { user } = await register();
    const { token } = await sessionsRepo(db).create(user.id, Date.now() - SESSION_TTL_MS - 1000);

    const first = await app.request('GET', '/auth/me', { token });
    assert.equal(first.status, 401);
    assert.deepEqual(first.body, { error: 'SESSION_EXPIRED' });

    const second = await app.request('GET', '/auth/me', { token });
    assert.deepEqual(second.body, { error: 'UNAUTHORIZED' });
  });
});

describe('session renewal', () => {
  const expiryOf = async (token: string) =>
    (await sessionsRepo(db).findValid(hashToken(token)))?.expiresAt as number;

  test('a session not used for a day is renewed to a full 30 days (R2.3)', async () => {
    const { user } = await register();
    const { token } = await sessionsRepo(db).create(user.id, Date.now() - 10 * 24 * 60 * 60 * 1000);
    const before = await expiryOf(token);

    assert.equal((await app.request('GET', '/auth/me', { token })).status, 200);
    const after = await expiryOf(token);
    assert.ok(after > before);
    assert.ok(after >= Date.now() + SESSION_TTL_MS - 5000);
  });

  test('a fresh session is left alone, so reads stay reads', async () => {
    const { user } = await register();
    const { token } = await sessionsRepo(db).create(user.id, Date.now() - SESSION_RENEW_AFTER_MS / 2);
    const before = await expiryOf(token);
    await app.request('GET', '/auth/me', { token });
    assert.equal(await expiryOf(token), before);
  });
});

describe('POST /auth/logout', () => {
  test('204, deletes the session; me then returns 401 (R2.4)', async () => {
    const { token, user } = await register();
    const res = await app.request('POST', '/auth/logout', { token });
    assert.equal(res.status, 204);
    assert.equal(res.body, undefined);

    const me = await app.request('GET', '/auth/me', { token });
    assert.equal(me.status, 401);
    assert.deepEqual(me.body, { error: 'UNAUTHORIZED' });

    const { rows } = await db.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1', [user.id]);
    assert.equal(rows[0].n, 0);
  });

  test('only ends the session it was called with', async () => {
    const { token, user } = await register();
    const login = await app.request('POST', '/auth/login', {
      body: { email: user.email, password: PASSWORD },
    });
    await app.request('POST', '/auth/logout', { token });
    const me = await app.request('GET', '/auth/me', { token: login.body.token });
    assert.equal(me.status, 200);
  });

  test('without a token -> 401 UNAUTHORIZED', async () => {
    const res = await app.request('POST', '/auth/logout');
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'UNAUTHORIZED' });
  });
});

describe('persistence of credentials', () => {
  test('only the session token hash is stored (R2.2)', async () => {
    const { token } = await register();
    const dump = JSON.stringify((await db.query('SELECT * FROM sessions')).rows);
    assert.equal(dump.includes(token), false);
  });
});

describe('DELETE /auth/account', () => {
  test('204, removes the user with sessions, tasks and birthdays; other users stay', async () => {
    const { token, user } = await register();
    const other = await register();
    await app.request('POST', '/tasks', { token, body: makeTask() });
    await app.request('POST', '/birthdays', { token, body: makeBirthday() });
    await app.request('POST', '/tasks', { token: other.token, body: makeTask() });

    const res = await app.request('DELETE', '/auth/account', { token, body: { password: PASSWORD } });
    assert.equal(res.status, 204);
    assert.equal(res.body, undefined);

    for (const table of ['users', 'sessions', 'tasks', 'birthdays']) {
      const column = table === 'users' ? 'id' : 'user_id';
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [user.id]);
      assert.equal(rows[0].n, 0, table);
    }
    assert.equal((await app.request('GET', '/auth/me', { token })).status, 401);
    assert.equal((await app.request('GET', '/tasks', { token: other.token })).body.length, 1);

    const login = await app.request('POST', '/auth/login', { body: { email: user.email, password: PASSWORD } });
    assert.equal(login.status, 401);
  });

  test('an email account needs its password: without one -> 400 PASSWORD_REQUIRED, nothing is deleted', async () => {
    const { token } = await register();
    for (const body of [undefined, {}, { password: '' }, { password: 5 }]) {
      const res = await app.request('DELETE', '/auth/account', { token, body });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { error: 'PASSWORD_REQUIRED' });
    }
    assert.equal((await app.request('GET', '/auth/me', { token })).status, 200);
  });

  test('a wrong password -> 401 WRONG_PASSWORD and the account stays (also for an oversized one)', async () => {
    const { token } = await register();
    for (const password of ['not-the-one', 'a'.repeat(100_000)]) {
      const res = await app.request('DELETE', '/auth/account', { token, body: { password } });
      assert.equal(res.status, 401);
      assert.deepEqual(res.body, { error: 'WRONG_PASSWORD' });
    }
    assert.equal((await app.request('GET', '/auth/me', { token })).status, 200);
  });

  test('guessing the password is limited: after repeated failures even the right one is refused', async () => {
    const limited = await startApp(db, { authRateLimits: { ipMax: 100, emailMax: 3, windowMs: 60_000 } });
    try {
      const reg = await limited.request('POST', '/auth/register', { body: { email: uniqueEmail(), password: PASSWORD } });
      const token = reg.body.token;
      for (let i = 0; i < 3; i++) {
        assert.equal((await limited.request('DELETE', '/auth/account', { token, body: { password: `guess-${i}-xx` } })).status, 401);
      }
      const blocked = await limited.request('DELETE', '/auth/account', { token, body: { password: PASSWORD } });
      assert.equal(blocked.status, 429);
      assert.equal((await limited.request('GET', '/auth/me', { token })).status, 200);
    } finally {
      await limited.close();
    }
  });

  test('without a token -> 401 UNAUTHORIZED', async () => {
    const res = await app.request('DELETE', '/auth/account');
    assert.equal(res.status, 401);
  });
});

describe('free access whitelist', () => {
  test('whitelisted emails are marked free on register, login and /auth/me; others are not', async () => {
    const freeApp = await startApp(db, { freeAccessEmails: ['friend@example.com'] });
    try {
      const body = { email: ' Friend@Example.com ', password: PASSWORD };
      const registered = await freeApp.request('POST', '/auth/register', { body });
      assert.equal(registered.body.user.free, true);

      const login = await freeApp.request('POST', '/auth/login', { body });
      assert.equal(login.body.user.free, true);

      const me = await freeApp.request('GET', '/auth/me', { token: login.body.token });
      assert.equal(me.body.user.free, true);

      const other = await freeApp.request('POST', '/auth/register', {
        body: { email: 'stranger@example.com', password: PASSWORD },
      });
      assert.equal(other.body.user.free, false);
    } finally {
      await freeApp.close();
    }
  });
});
