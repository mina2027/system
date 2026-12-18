import { Schema, model, type InferSchemaType } from 'mongoose';

const departmentSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true, unique: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export const DepartmentModel = model('Department', departmentSchema);

const employeeSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    fullName: { type: String, required: true, trim: true },
    nationalId: { type: String, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', index: true },
    departmentId: { type: Schema.Types.ObjectId, ref: 'Department', index: true },
    position: { type: String, trim: true },
    hireDate: { type: Date },
    salaryMinor: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['active', 'on_leave', 'terminated'], default: 'active', index: true },
    address: { type: String },
  },
  { timestamps: true },
);
employeeSchema.index({ fullName: 1 });

export type Employee = InferSchemaType<typeof employeeSchema>;
export const EmployeeModel = model('Employee', employeeSchema);

const attendanceSchema = new Schema(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    date: { type: Date, required: true },
    checkIn: { type: String },
    checkOut: { type: String },
    status: { type: String, enum: ['present', 'absent', 'late', 'leave'], default: 'present' },
    notes: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
attendanceSchema.index({ employeeId: 1, date: 1 }, { unique: true });
export const AttendanceModel = model('Attendance', attendanceSchema);

const leaveRequestSchema = new Schema(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    type: { type: String, enum: ['annual', 'sick', 'unpaid', 'other'], required: true },
    fromDate: { type: Date, required: true },
    toDate: { type: Date, required: true },
    days: { type: Number, required: true, min: 1 },
    reason: { type: String },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedByName: { type: String },
    decidedAt: { type: Date },
    decisionNote: { type: String },
  },
  { timestamps: true },
);
export const LeaveRequestModel = model('LeaveRequest', leaveRequestSchema);

const payrollRunSchema = new Schema(
  {
    month: { type: String, required: true, unique: true },
    lines: [
      {
        _id: false,
        employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
        code: { type: String },
        fullName: { type: String },
        baseSalaryMinor: { type: Number, required: true },
        deductionsMinor: { type: Number, default: 0 },
        netMinor: { type: Number, required: true },
      },
    ],
    totalMinor: { type: Number, required: true },
    notes: { type: String },
    status: { type: String, enum: ['posted'], default: 'posted' },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String },
  },
  { timestamps: true },
);
export type PayrollRun = InferSchemaType<typeof payrollRunSchema>;
export const PayrollRunModel = model('PayrollRun', payrollRunSchema);
