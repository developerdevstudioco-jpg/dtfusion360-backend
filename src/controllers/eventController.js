const Event = require("../models/Events")

// GET /events
exports.getEvents = async (req, res) => {
  try {
    const employeeCode = req.user.employeeCode;
    const employeeName = req.user.name;

    let query = {};

    if (employeeCode || employeeName) {
      query = {
        $or: [
          ...(employeeCode ? [{ employeeCode }] : []),
          ...(employeeName ? [{ attendees: employeeName }] : []),
        ],
      };
    }

    const events = await Event.find(query);

    const cleanedEvents = events
      .filter(e => e && e.title && e.type && e.date)
      .map(e => ({
        id: e._id.toString(),
        employeeCode: e.employeeCode || "",
        title: e.title,
        type: e.type,
        date: e.date,
        startTime: e.startTime || "",
        endTime: e.endTime || "",
        location: e.location || "",
        attendees: Array.isArray(e.attendees) ? e.attendees : [],
        description: e.description || "",
        project: e.project || "",
        priority: e.priority || "medium",
        recurrence: e.recurrence || "none",
        recurrenceEndDate: e.recurrenceEndDate || "",
        status: e.status || "active",
        history: Array.isArray(e.history) ? e.history : []
      }));

    return res.status(200).json(cleanedEvents);

  } catch (err) {
    console.error(err);
    return res.status(200).json([]); // never break FE
  }
};
// POST /events
exports.createEvent = async (req, res) => {
  try {
    const {
      title,
      type,
      date,
      startTime,
      endTime,
      location,
      attendees,
      description,
      project,
      priority,
      recurrence,
      recurrenceEndDate,
      status
    } = req.body;

    // basic validation
    if (!title || !type || !date) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    const newEvent = new Event({
      title,
      type,
      date,
      employeeCode: req.user.employeeCode,
      startTime: startTime || "",
      endTime: endTime || "",
      location: location || "",
      attendees: Array.isArray(attendees) ? attendees : [],
      description: description || "",
      project: project || "",
      priority: priority || "medium",
      recurrence: recurrence || "none",
      recurrenceEndDate: recurrenceEndDate || "",
      status: status === "completed" ? "completed" : "active",
      history: [{
        action: "CREATED",
        previousStatus: "",
        status: status === "completed" ? "completed" : "active",
        updatedBy: req.user.name,
        updatedAt: new Date().toISOString(),
      }]
    });

    await newEvent.save();

    return res.status(201).json({
      id: newEvent._id.toString(),
      employeeCode: newEvent.employeeCode || "",
      title: newEvent.title,
      type: newEvent.type,
      date: newEvent.date,
      startTime: newEvent.startTime || "",
      endTime: newEvent.endTime || "",
      location: newEvent.location || "",
      attendees: Array.isArray(newEvent.attendees) ? newEvent.attendees : [],
      description: newEvent.description || "",
      project: newEvent.project || "",
      priority: newEvent.priority || "medium",
      recurrence: newEvent.recurrence || "none",
      recurrenceEndDate: newEvent.recurrenceEndDate || "",
      status: newEvent.status || "active",
      history: Array.isArray(newEvent.history) ? newEvent.history : []
    });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Create failed" });
  }
};

exports.updateEventStatus = async (req, res) => {
  try {
    const status = String(req.body?.status || "").toLowerCase()
    if (!req.params.id || !["active", "completed"].includes(status)) {
      return res.status(400).json({ message: "Invalid event status" })
    }
    const event = await Event.findOne({ _id: req.params.id, employeeCode: req.user.employeeCode })
    if (!event) return res.status(404).json({ message: "Event not found or not editable by this user" })
    const previousStatus = event.status || "active"
    if (previousStatus !== status) {
      event.history.push({
        action: status === "completed" ? "COMPLETED" : "REOPENED",
        previousStatus,
        status,
        updatedBy: req.user.name,
        updatedAt: new Date().toISOString(),
      })
      event.status = status
      await event.save()
    }
    return res.json({
      id: event._id.toString(), employeeCode: event.employeeCode || "", title: event.title, type: event.type, date: event.date,
      startTime: event.startTime || "", endTime: event.endTime || "", location: event.location || "",
      attendees: Array.isArray(event.attendees) ? event.attendees : [], description: event.description || "",
      project: event.project || "", priority: event.priority || "medium", recurrence: event.recurrence || "none",
      recurrenceEndDate: event.recurrenceEndDate || "", status: event.status || "active",
      history: Array.isArray(event.history) ? event.history : [],
    })
  } catch (err) {
    console.error(err)
    return res.status(500).json({ message: "Event status update failed" })
  }
}
