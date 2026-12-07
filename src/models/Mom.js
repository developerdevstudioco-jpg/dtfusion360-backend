const mongoose = require("mongoose")
const { MOM_MEETING_TYPE_VALUES, normalizeMoMMeetingType } = require("../constants/mom")

const MomSchema = new mongoose.Schema({
   employeeCode: {
  type: String,
  required: true
},
    meetingName:String,
    referenceNumber:String,
    date:String,
    dtplUsers:[String],
    externalUsers: [
    {
      name: String,
      organization: String,
      designation: String
    }
  ],
    meetingType:{
      type: String,
      enum: MOM_MEETING_TYPE_VALUES,
      default: "internal",
      set: normalizeMoMMeetingType
    },
    agenda:String,
    venue:String,
    meetingLink:String,
    projectLink:String,
    discussionPoints:String,
    discussion:String,
    targetDate:String,
    status:{ type: String, default: "Open" },
    actionItems: [
      {
        discussionPoint: String,
        action: String,
        responsibilityId: String,
        responsibilityName: String,
        targetDate: String,
        assignedDate: String,
        priority: { type: String, default: 'Medium' },
        status: { type: String, default: 'Open' },
        progress: { type: Number, default: 0, min: 0, max: 100 },
        remark: String,
        evidence: { type: [mongoose.Schema.Types.Mixed], default: [] },
        history: { type: [mongoose.Schema.Types.Mixed], default: [] },
      }
    ],
    nextMeeting:String,
    history: { type: [mongoose.Schema.Types.Mixed], default: [] }
})

MomSchema.set("toJSON",{
    transform:(doc,ret)=>{
        ret.id = ret._id.toString()
        delete ret._id
        delete ret.__v
    }
})

module.exports = mongoose.model("Mom",MomSchema)
