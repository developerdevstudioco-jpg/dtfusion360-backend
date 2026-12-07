require('dotenv').config()
const mongoose = require('mongoose')
const User = require('./src/models/Users')
const Department = require('./src/models/Department')
const Plant = require('./src/models/Plant')

async function main() {
  await mongoose.connect(process.env.MONGO_URI)
  const [users, departments, plants] = await Promise.all([
    User.find({ isActive: true }).select('role plantIds departmentIds').lean(),
    Department.find({}).select('id name plantId isActive').lean(),
    Plant.find({}).select('id name isActive').lean(),
  ])

  const summary = plants.map((plant) => ({
    plantId: plant.id,
    plant: plant.name,
    activeUsers: users.filter((user) => (user.plantIds || []).includes(plant.id)).length,
    departments: departments
      .filter((department) => department.plantId === plant.id && department.isActive !== false)
      .map((department) => ({
        id: department.id,
        name: department.name,
        users: users.filter((user) =>
          (user.plantIds || []).includes(plant.id)
          && (user.departmentIds || []).includes(department.id)
        ).length,
      })),
  }))

  console.log(JSON.stringify({
    activeUsers: users.length,
    usersWithoutPlant: users.filter((user) => !(user.plantIds || []).length).length,
    summary,
  }, null, 2))
  await mongoose.disconnect()
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
