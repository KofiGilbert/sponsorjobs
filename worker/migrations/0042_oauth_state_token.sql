-- "Continue with Google" started with a bearer token (attach the Google e-mail to that account):
-- the sha256 of that token, so the callback can check the token is still live (not signed out,
-- not expired) and its account not suspended or deleted before it attaches anything. NULL when the
-- start carried no token (a plain sign-in). src/signin.ts googleStart / googleCallback.
ALTER TABLE oauth_states ADD COLUMN token_hash TEXT;
