const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { test } = require("node:test");

const controllerPath = path.resolve(
  __dirname,
  "../controllers/userController.js",
);
const state = {};

const User = {
  find(filter) {
    state.filter = filter;

    return {
      select(fields) {
        state.selectedFields = fields;
        return this;
      },
      async lean() {
        if (state.error) {
          throw state.error;
        }

        return state.users;
      },
    };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent?.filename === controllerPath && request === "../models/User") {
    return User;
  }

  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[controllerPath];
const { getAllUsers } = require(controllerPath);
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
  };
}

test("returns only safe user fields", async () => {
  state.error = null;
  state.filter = undefined;
  state.selectedFields = undefined;
  state.users = [
    {
      _id: { toString: () => "user-id" },
      name: "Ada Lovelace",
      email: "ada@example.com",
      role: "user",
      password: "password-hash",
      refreshToken: "refresh-token",
      accessToken: "access-token",
    },
  ];

  const response = createResponse();
  await getAllUsers({}, response);

  assert.deepEqual(state.filter, {});
  assert.equal(state.selectedFields, "_id name email role");
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    users: [
      {
        _id: "user-id",
        name: "Ada Lovelace",
        email: "ada@example.com",
        role: "user",
      },
    ],
  });
});

test("returns an explicit server error when the user query fails", async () => {
  state.error = new Error("database unavailable");
  const response = createResponse();
  const originalConsoleError = console.error;
  console.error = () => {};

  try {
    await getAllUsers({}, response);
  } finally {
    console.error = originalConsoleError;
    state.error = null;
  }

  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.body, { message: "Failed to fetch users" });
});
