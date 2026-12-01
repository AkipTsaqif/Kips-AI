create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" boolean not null, "image" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create table "session" ("id" text not null primary key, "expiresAt" timestamptz not null, "token" text not null unique, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);

create table "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null);

create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create index "session_userId_idx" on "session" ("userId");

create index "account_userId_idx" on "account" ("userId");

create index "verification_identifier_idx" on "verification" ("identifier");
CREATE TABLE customer_balance (user_id text PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE, credits bigint NOT NULL DEFAULT 0 CHECK (credits >= 0));
CREATE TABLE api_key (id text PRIMARY KEY, user_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE, digest text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz);
CREATE INDEX api_key_user_id_idx ON api_key (user_id);
CREATE FUNCTION initialize_customer_balance() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO customer_balance (user_id) VALUES (NEW.id); RETURN NEW; END $$;
CREATE TRIGGER user_initialize_balance AFTER INSERT ON "user" FOR EACH ROW EXECUTE FUNCTION initialize_customer_balance();

CREATE UNIQUE INDEX account_provider_subject_unique ON account ("providerId", "accountId");
