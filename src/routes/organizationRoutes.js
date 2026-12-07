
const express=require("express")
const router=express.Router()
const auth = require("../middleware/auth")

const {
listOrganization,
listOrganizationDirectory,
addPlant,
deletePlant,
updatePlant,
addDepartment,
updateDepartment,
addTeam,
updateTeam,
addUser,
updateUser,
listUsers,
toggleUserStatus,
deleteUser
}=require("../controllers/organizationController")

router.use(auth)

router.post("/directory", listOrganizationDirectory)

router.use(auth.requireRoles("SuperAdmin", "PlantAdmin"))
const superAdminOnly = auth.requireRoles("SuperAdmin")

router.post("/list",listOrganization)

router.post("/plants/add",superAdminOnly,addPlant)
router.post("/plants/delete",superAdminOnly,deletePlant)
router.post("/plants/update",superAdminOnly,updatePlant)

router.post("/departments/add",addDepartment)
router.post("/departments/update",updateDepartment)

router.post("/teams/add",addTeam)
router.post("/teams/update",updateTeam)

router.post("/users/add", addUser)
router.post("/users/update", updateUser)
router.post("/users/toggle-status",toggleUserStatus)
router.post("/users/delete", deleteUser)

module.exports=router
