const Order = require("../models/Order");
const Cart = require("../models/Cart");
const Product = require("../models/Product");
const mongoose = require("mongoose");

class OrderCancellationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function cancelOrderWithStock(orderId, userId) {
  const session = await mongoose.startSession();
  let cancelledOrder;

  try {
    await session.withTransaction(
      async () => {
        const orderFilter = { _id: orderId };

        if (userId) {
          orderFilter.user = userId;
        }

        const order = await Order.findOne(orderFilter).session(session);

        if (!order) {
          throw new OrderCancellationError(404, "Order not found");
        }

        if (order.status === "cancelled") {
          cancelledOrder = order;
          return;
        }

        if (order.status !== "pending") {
          throw new OrderCancellationError(
            409,
            "Only pending orders can be cancelled",
          );
        }

        const quantitiesByProduct = new Map();

        for (const item of order.items) {
          const productId = item.product?._id
            ? item.product._id.toString()
            : item.product?.toString();

          if (
            !productId ||
            !mongoose.Types.ObjectId.isValid(productId) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1
          ) {
            throw new OrderCancellationError(
              409,
              "Order contains invalid product or quantity data",
            );
          }

          const totalQuantity =
            (quantitiesByProduct.get(productId) || 0) + item.quantity;

          if (!Number.isSafeInteger(totalQuantity)) {
            throw new OrderCancellationError(
              409,
              "Order contains an invalid total product quantity",
            );
          }

          quantitiesByProduct.set(productId, totalQuantity);
        }

        for (const [productId, quantity] of quantitiesByProduct) {
          const result = await Product.updateOne(
            { _id: productId },
            { $inc: { stock: quantity } },
            { session },
          );

          if (result.matchedCount === 0) {
            throw new OrderCancellationError(
              409,
              `Product ${productId} no longer exists; order was not cancelled`,
            );
          }
        }

        cancelledOrder = await Order.findOneAndUpdate(
          { ...orderFilter, status: "pending" },
          { $set: { status: "cancelled" } },
          { new: true, session },
        );

        if (!cancelledOrder) {
          throw new OrderCancellationError(
            409,
            "Order status changed while it was being cancelled",
          );
        }
      },
      {
        readPreference: "primary",
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
      },
    );

    return cancelledOrder;
  } finally {
    await session.endSession();
  }
}

function respondToCancellationError(res, error, context) {
  if (error instanceof OrderCancellationError) {
    return res.status(error.status).send(error.message);
  }

  console.error(context, error);
  return res.status(500).send("Failed to cancel order and restore stock");
}

/*
|--------------------------------------------------------------------------
| CLIENT
|--------------------------------------------------------------------------
*/

/*
|--------------------------------------------------------------------------
| CREATE ORDER
|--------------------------------------------------------------------------
*/

const createOrder = async (req, res) => {
  try {
    const userId = req.user.id;

    console.log("CREATE ORDER USER:", userId);

    // Find user's cart
    const cart = await Cart.findOne({ user: userId }).populate(
      "items.product"
    );

    if (!cart) {
      return res.status(404).json({
        message: "Cart not found",
      });
    }

    if (!cart.items || cart.items.length === 0) {
      return res.status(400).json({
        message: "Your cart is empty",
      });
    }

    // Validate shipping address
    const {
      firstName,
      lastName,
      street,
      city,
      wilaya,
      phone,
    } = req.body.shippingAddress || {};

    if (
      !firstName ||
      !lastName ||
      !street ||
      !city ||
      !wilaya ||
      !phone
    ) {
      return res.status(400).json({
        message: "Please provide complete shipping information",
      });
    }

    let totalPrice = 0;
    const orderItems = [];

    // Validate products and calculate total price
    for (const item of cart.items) {
      const product = await Product.findById(item.product._id);

      if (!product) {
        return res.status(404).json({
          message: `Product not found: ${item.product.name}`,
        });
      }

      if (product.stock < item.quantity) {
        return res.status(400).json({
          message: `Insufficient stock for ${product.name}`,
        });
      }

      orderItems.push({
        product: product._id,
        quantity: item.quantity,
        price: product.price,
      });

      totalPrice += product.price * item.quantity;
    }

    // Create order
    const order = await Order.create({
      user: userId,
      items: orderItems,
      shippingAddress: {
        firstName,
        lastName,
        street,
        city,
        wilaya,
        phone,
      },
      totalPrice,
    });

    // Decrease product stock
    for (const item of cart.items) {
      await Product.findByIdAndUpdate(item.product._id, {
        $inc: { stock: -item.quantity },
      });
    }

    // Clear cart after successful order
    cart.items = [];
    await cart.save();

    return res.status(201).json({
      message: "Order created successfully",
      order,
    });
  } catch (error) {
    console.error("Create order error:", error);

    return res.status(500).json({
      message: "Failed to create order",
      error: error.message,
    });
  }
};

/*
|--------------------------------------------------------------------------
| GET MY ORDERS
|--------------------------------------------------------------------------
*/

const getMyOrders = async (req, res) => {
  try {
    const userId = req.user.id;

    const orders = await Order.find({
      user: userId,
    })
      .populate("items.product", "name image price")
      .sort({ createdAt: -1 });

    if (orders.length === 0) {
      return res.status(404).send("No orders found");
    }

    return res.status(200).json({
      message: "Orders fetched successfully",
      orders,
    });
  } catch (error) {
    console.error("Get my orders error:", error);

    return res.status(500).send("Failed to fetch orders");
  }
};

/*
|--------------------------------------------------------------------------
| GET MY ORDER
|--------------------------------------------------------------------------
*/

const getMyOrder = async (req, res) => {
  try {
    const userId = req.user.id;
    const { orderId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).send("Invalid order ID");
    }

    const order = await Order.findOne({
      _id: orderId,
      user: userId,
    }).populate("items.product", "name image price");

    if (!order) {
      return res.status(404).send("Order not found");
    }

    return res.status(200).json({
      message: "Order fetched successfully",
      order,
    });
  } catch (error) {
    console.error("Get my order error:", error);

    return res.status(500).send("Failed to fetch order");
  }
};

/*
|--------------------------------------------------------------------------
| CANCEL MY ORDER
|--------------------------------------------------------------------------
*/

const cancelMyOrder = async (req, res) => {
  try {
    const userId = req.user.id;
    const { orderId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).send("Invalid order ID");
    }

    const order = await cancelOrderWithStock(orderId, userId);

    return res.status(200).json({
      message: "Order cancelled successfully",
      order,
    });
  } catch (error) {
    return respondToCancellationError(res, error, "Cancel order error:");
  }
};

/*
|--------------------------------------------------------------------------
| ADMIN
|--------------------------------------------------------------------------
*/

/*
|--------------------------------------------------------------------------
| GET ALL ORDERS
|--------------------------------------------------------------------------
*/

const getAllOrders = async (req, res) => {
  try {
    const orders = await Order.find()
      .populate("user", "name email")
      .populate("items.product", "name image price")
      .sort({ createdAt: -1 });

    if (orders.length === 0) {
      return res.status(404).send("There are no orders");
    }

    return res.status(200).json({
      message: "Orders fetched successfully",
      orders,
    });
  } catch (error) {
    console.error("Get all orders error:", error);

    return res.status(500).send("Failed to fetch orders");
  }
};

/*
|--------------------------------------------------------------------------
| GET ORDER
|--------------------------------------------------------------------------
*/

const getOrder = async (req, res) => {
  try {
    const { orderId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).send("Invalid order ID");
    }

    const order = await Order.findById(orderId)
      .populate("user", "name email")
      .populate("items.product", "name image price");

    if (!order) {
      return res.status(404).send("Order not found");
    }

    return res.status(200).json({
      message: "Order fetched successfully",
      order,
    });
  } catch (error) {
    console.error("Get order error:", error);

    return res.status(500).send("Failed to fetch order");
  }
};

/*
|--------------------------------------------------------------------------
| UPDATE ORDER STATUS
|--------------------------------------------------------------------------
*/

const updateOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status } = req.body;

    const allowedStatuses = [
      "pending",
      "confirmed",
      "shipped",
      "delivered",
      "cancelled",
    ];

    if (!status) {
      return res.status(400).send("Status is required");
    }

    if (!allowedStatuses.includes(status)) {
      return res.status(400).send("Invalid status");
    }

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).send("Invalid order ID");
    }

    if (status === "cancelled") {
      const order = await cancelOrderWithStock(orderId);

      return res.status(200).json({
        message: "Order status updated successfully",
        order,
      });
    }

    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).send("Order not found");
    }

    if (order.status === "cancelled") {
      return res.status(409).send("Cancelled orders cannot be reopened");
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: orderId, status: order.status },
      { $set: { status } },
      { new: true },
    );

    if (!updatedOrder) {
      return res.status(409).send("Order status changed; please try again");
    }

    return res.status(200).json({
      message: "Order status updated successfully",
      order: updatedOrder,
    });
  } catch (error) {
    if (error instanceof OrderCancellationError) {
      return res.status(error.status).send(error.message);
    }

    console.error("Update order status error:", error);

    return res.status(500).send("Failed to update order status");
  }
};

const cancelOrder = async (req, res) => {
  try {
    const { orderId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).send("Invalid order ID");
    }

    const order = await cancelOrderWithStock(orderId);

    return res.status(200).json({
      message: "Order cancelled successfully and stock restored",
      order,
    });
  } catch (error) {
    return respondToCancellationError(res, error, "Cancel order error:");
  }
};

/*
|--------------------------------------------------------------------------
| EXPORTS
|--------------------------------------------------------------------------
*/

module.exports = {
  createOrder,
  getMyOrders,
  getMyOrder,
  cancelMyOrder,
  getAllOrders,
  getOrder,
  updateOrderStatus,
  cancelOrder,
  deleteOrder: cancelOrder,
};
