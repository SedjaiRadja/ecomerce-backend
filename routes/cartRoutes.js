const express = require("express");
const {
  addProductToCart,
  getCart,
  updateCartQuantity,
  removeProductToCart,
  clearCart,
  getCartCount
} = require("../controllers/cartController");

const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

router.post("/", authMiddleware, addProductToCart);
router.get("/", authMiddleware, getCart);
router.get("/count", authMiddleware, getCartCount);
router.put("/:productId", authMiddleware, updateCartQuantity);

router.delete("/clear", authMiddleware, clearCart);
router.delete("/:productId", authMiddleware, removeProductToCart);

module.exports = router;
