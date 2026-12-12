const middAuth = require("../middleware/authMiddleware");
const express = require("express");
const router = express.Router();
const adminMiddleware = require("../middleware/adminMiddleware");
const { getAllUsers } = require("../controllers/userController");

router.get("/", middAuth, adminMiddleware, getAllUsers);
router.get("/profile", middAuth, (req, res) => {
  res.send(req.user);
});
module.exports = router;
