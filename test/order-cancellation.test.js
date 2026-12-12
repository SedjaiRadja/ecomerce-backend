const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { beforeEach, test } = require("node:test");

const orderId = "a".repeat(24);
const firstProductId = "b".repeat(24);
const secondProductId = "c".repeat(24);
const controllerPath = path.resolve(
  __dirname,
  "../controllers/orderController.js",
);

let state;

function createOrder(overrides = {}) {
  return {
    _id: orderId,
    user: "d".repeat(24),
    status: "pending",
    items: [
      { product: firstProductId, quantity: 2 },
      { product: secondProductId, quantity: 1 },
      { product: firstProductId, quantity: 3 },
    ],
    ...overrides,
  };
}

function matchesOrder(filter) {
  return (
    state.order &&
    state.order._id === filter._id &&
    (!filter.user || state.order.user === filter.user) &&
    (!filter.status || state.order.status === filter.status)
  );
}

const Order = {
  findOne(filter) {
    return {
      session: async () => (matchesOrder(filter) ? state.order : null),
    };
  },
  findById(id) {
    return Promise.resolve(state.order?._id === id ? state.order : null);
  },
  async findOneAndUpdate(filter, update) {
    if (!matchesOrder(filter)) {
      return null;
    }

    Object.assign(state.order, update.$set);
    return state.order;
  },
};

const Product = {
  async updateOne(filter, update) {
    const product = state.products.get(filter._id);

    if (!product) {
      return { matchedCount: 0 };
    }

    if (state.failProductId === filter._id) {
      throw new Error("Simulated stock write failure");
    }

    product.stock += update.$inc.stock;
    return { matchedCount: 1 };
  },
};

const mongoose = {
  Types: {
    ObjectId: {
      isValid(value) {
        return /^[a-f\d]{24}$/i.test(value);
      },
    },
  },
  async startSession() {
    return {
      async withTransaction(callback) {
        const orderStatus = state.order?.status;
        const stocks = new Map(
          [...state.products].map(([id, product]) => [id, product.stock]),
        );

        try {
          await callback();
        } catch (error) {
          if (state.order) {
            state.order.status = orderStatus;
          }
          for (const [id, stock] of stocks) {
            state.products.get(id).stock = stock;
          }
          throw error;
        }
      },
      async endSession() {},
    };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent?.filename === controllerPath) {
    if (request === "../models/Order") return Order;
    if (request === "../models/Cart") return {};
    if (request === "../models/Product") return Product;
    if (request === "mongoose") return mongoose;
  }

  return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[controllerPath];
const controller = require(controllerPath);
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

beforeEach(() => {
  state = {
    order: createOrder(),
    products: new Map([
      [firstProductId, { stock: 5 }],
      [secondProductId, { stock: 10 }],
    ]),
    failProductId: null,
  };
});

test("cancels the order and restores combined quantities for all products", async () => {
  const res = createResponse();

  await controller.cancelOrder({ params: { orderId } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(state.order.status, "cancelled");
  assert.equal(state.products.get(firstProductId).stock, 10);
  assert.equal(state.products.get(secondProductId).stock, 11);
  assert.equal(res.body.order._id, orderId);
});

test("repeated cancellation does not restore stock again", async () => {
  const firstResponse = createResponse();
  const secondResponse = createResponse();

  await controller.cancelOrder({ params: { orderId } }, firstResponse);
  await controller.cancelOrder({ params: { orderId } }, secondResponse);

  assert.equal(firstResponse.statusCode, 200);
  assert.equal(secondResponse.statusCode, 200);
  assert.equal(state.products.get(firstProductId).stock, 10);
  assert.equal(state.products.get(secondProductId).stock, 11);
  assert.equal(state.order.status, "cancelled");
});

test("rolls back earlier stock increments if a later product is missing", async () => {
  state.products.delete(secondProductId);
  const res = createResponse();

  await controller.cancelOrder({ params: { orderId } }, res);

  assert.equal(res.statusCode, 409);
  assert.match(res.body, /no longer exists/);
  assert.equal(state.order.status, "pending");
  assert.equal(state.products.get(firstProductId).stock, 5);
});

test("rolls back stock updates when a product write fails", async () => {
  state.failProductId = secondProductId;
  const res = createResponse();

  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    await controller.cancelOrder({ params: { orderId } }, res);
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(res.statusCode, 500);
  assert.equal(state.order.status, "pending");
  assert.equal(state.products.get(firstProductId).stock, 5);
  assert.equal(state.products.get(secondProductId).stock, 10);
});

test("does not restore stock for a non-pending order", async () => {
  state.order.status = "shipped";
  const res = createResponse();

  await controller.cancelOrder({ params: { orderId } }, res);

  assert.equal(res.statusCode, 409);
  assert.equal(state.order.status, "shipped");
  assert.equal(state.products.get(firstProductId).stock, 5);
  assert.equal(state.products.get(secondProductId).stock, 10);
});

test("validates the order id before starting a cancellation", async () => {
  const res = createResponse();

  await controller.cancelOrder({ params: { orderId: "invalid" } }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(state.order.status, "pending");
});

test("admin status updates to cancelled use the stock-restoring transaction", async () => {
  const res = createResponse();

  await controller.updateOrderStatus(
    { params: { orderId }, body: { status: "cancelled" } },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(state.order.status, "cancelled");
  assert.equal(state.products.get(firstProductId).stock, 10);
  assert.equal(state.products.get(secondProductId).stock, 11);
});

test("user cancellation also restores stock within the same workflow", async () => {
  const res = createResponse();

  await controller.cancelMyOrder(
    { params: { orderId }, user: { id: state.order.user } },
    res,
  );

  assert.equal(res.statusCode, 200);
  assert.equal(state.order.status, "cancelled");
  assert.equal(state.products.get(firstProductId).stock, 10);
  assert.equal(state.products.get(secondProductId).stock, 11);
});

test("cancelled orders cannot be reopened through status updates", async () => {
  state.order.status = "cancelled";
  const res = createResponse();

  await controller.updateOrderStatus(
    { params: { orderId }, body: { status: "pending" } },
    res,
  );

  assert.equal(res.statusCode, 409);
  assert.equal(state.order.status, "cancelled");
  assert.equal(state.products.get(firstProductId).stock, 5);
  assert.equal(state.products.get(secondProductId).stock, 10);
});
