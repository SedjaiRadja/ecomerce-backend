const User = require("../models/User");

const getAllUsers = async (req, res) => {
  try {
    const users = await User.find({})
      .select("_id name email role")
      .lean();

    return res.status(200).json({
      users: users.map((user) => ({
        _id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
      })),
    });
  } catch (error) {
    console.error("Get all users error:", error);

    return res.status(500).json({
      message: "Failed to fetch users",
    });
  }
};

module.exports = { getAllUsers };
