const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { test } = require("node:test");

const controllerPath = path.resolve(
  __dirname,
  "../controllers/authController.js",
);
const userId = "admin-user-id";
const refreshToken = "valid-refresh-token";
const state = {};

const User = {
  async findById(id) {
    return id === userId
      ? { _id: userId, role: "admin", refreshToken }
      : null;
  },
};

const jwt = {
  verify(token, secret) {
    assert.equal(token, refreshToken);
    assert.equal(secret, process.env.REFRESH_SECRET);
    return { id: userId };
  },
  sign(payload, secret, options) {
    state.signedPayload = payload;
    state.signedSecret = secret;
    state.signOptions = options;
    return "new-access-token";
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent?.filename === controllerPath) {
    if (request === "../models/User") return User;
    if (request === "bcrypt") return {};
    if (request === "jsonwebtoken") return jwt;
  }

  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[controllerPath];
const { refresh } = require(controllerPath);
Module._load = originalLoad;

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
  };
}

test("refresh issues a one-hour access token with the user's admin role", async (t) => {
  const previousJwtSecret = process.env.JWT_SECRET;
  const previousRefreshSecret = process.env.REFRESH_SECRET;
  process.env.JWT_SECRET = "test-jwt-secret";
  process.env.REFRESH_SECRET = "test-refresh-secret";
  t.after(() => {
    if (previousJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousJwtSecret;
    }

    if (previousRefreshSecret === undefined) {
      delete process.env.REFRESH_SECRET;
    } else {
      process.env.REFRESH_SECRET = previousRefreshSecret;
    }
  });

  const response = createResponse();
  await refresh({ body: { refreshToken } }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { accessToken: "new-access-token" });
  assert.deepEqual(state.signedPayload, { id: userId, role: "admin" });
  assert.equal(state.signedSecret, "test-jwt-secret");
  assert.deepEqual(state.signOptions, { expiresIn: "1h" });
});
