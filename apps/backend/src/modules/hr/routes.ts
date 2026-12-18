import { Router } from 'express';
import { z } from 'zod';
import {
  attendanceSchema,
  departmentSchema,
  employeeSchema,
  leaveRequestSchema,
  payrollRunSchema,
} from '@erp/validation';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import { asyncHandler, ok, paginated, parsePage, toSearchRegex } from '../../shared/http.js';
import { auditFromRequest } from '../../shared/audit.js';
import { nextCounter } from '../../shared/counters.js';
import { withTransaction } from '../../infrastructure/db/mongo.js';
import { getSettings } from '../organization/service.js';
import { mappedAccount, postJournal } from '../accounting/service.js';
import {
  AttendanceModel,
  DepartmentModel,
  EmployeeModel,
  LeaveRequestModel,
  PayrollRunModel,
} from './models.js';
import { authenticate, requirePermission } from '../identity/middleware.js';

export const hrRouter = Router();
hrRouter.use(authenticate);

function startOfDay(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('تاريخ غير صالح', 'INVALID_DATE');
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function serializeEmployee(employee: Record<string, any>) {
  return {
    id: String(employee._id),
    code: employee.code,
    fullName: employee.fullName,
    nationalId: employee.nationalId ?? '',
    phone: employee.phone ?? '',
    email: employee.email ?? '',
    branchId: employee.branchId ? String(employee.branchId) : '',
    departmentId: employee.departmentId ? String(employee.departmentId) : '',
    position: employee.position ?? '',
    hireDate: employee.hireDate,
    salaryMinor: employee.salaryMinor ?? 0,
    status: employee.status,
    address: employee.address ?? '',
    createdAt: employee.createdAt,
  };
}

// ---------------------------------------------------------------------------
// الأقسام
// ---------------------------------------------------------------------------

hrRouter.get(
  '/departments',
  requirePermission('hr.read'),
  asyncHandler(async (_req, res) => {
    const departments = await DepartmentModel.find().sort({ name: 1 }).lean();
    ok(res, departments.map((d) => ({ id: String(d._id), code: d.code, name: d.name, isActive: d.isActive })));
  }),
);

hrRouter.post(
  '/departments',
  requirePermission('hr.write'),
  asyncHandler(async (req, res) => {
    const body = departmentSchema.parse(req.body);
    const exists = await DepartmentModel.findOne({ name: body.name });
    if (exists) throw conflict('اسم القسم مستخدم بالفعل', 'DUPLICATE_KEY');
    let code = body.code?.trim().toUpperCase();
    if (!code) code = `DEPT-${String(await nextCounter('department_code')).padStart(3, '0')}`;
    const department = await DepartmentModel.create({ code, name: body.name });
    await auditFromRequest(req, 'department.create', 'Department', String(department._id), { after: body });
    ok(res, { id: String(department._id), code, name: department.name, isActive: true }, 201);
  }),
);

// ---------------------------------------------------------------------------
// الموظفون
// ---------------------------------------------------------------------------

hrRouter.get(
  '/employees',
  requirePermission('hr.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.departmentId === 'string' && req.query.departmentId) filter.departmentId = req.query.departmentId;
    if (page.search) {
      const rx = toSearchRegex(page.search);
      filter.$or = [{ fullName: rx }, { code: rx }, { phone: rx }, { nationalId: rx }];
    }
    const [employees, total] = await Promise.all([
      EmployeeModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      EmployeeModel.countDocuments(filter),
    ]);
    ok(res, paginated(employees.map(serializeEmployee), total, page.page, page.pageSize));
  }),
);

hrRouter.post(
  '/employees',
  requirePermission('hr.write'),
  asyncHandler(async (req, res) => {
    const body = employeeSchema.parse(req.body);
    let code = body.code?.trim().toUpperCase();
    if (!code) code = `EMP-${String(await nextCounter('employee_code')).padStart(5, '0')}`;
    const duplicate = await EmployeeModel.findOne({ code });
    if (duplicate) throw conflict('رمز الموظف مستخدم بالفعل', 'DUPLICATE_KEY');
    const employee = await EmployeeModel.create({
      code,
      fullName: body.fullName,
      nationalId: body.nationalId || undefined,
      phone: body.phone || undefined,
      email: body.email || undefined,
      branchId: body.branchId || undefined,
      departmentId: body.departmentId || undefined,
      position: body.position || undefined,
      hireDate: body.hireDate ? startOfDay(body.hireDate) : undefined,
      salaryMinor: body.salaryMinor ?? 0,
      status: body.status,
      address: body.address || undefined,
    });
    await auditFromRequest(req, 'employee.create', 'Employee', String(employee._id), {
      after: { code, fullName: body.fullName },
    });
    ok(res, serializeEmployee(employee.toObject()), 201);
  }),
);

hrRouter.patch(
  '/employees/:id',
  requirePermission('hr.write'),
  asyncHandler(async (req, res) => {
    const body = employeeSchema.partial().parse(req.body);
    const employee = await EmployeeModel.findById(req.params.id);
    if (!employee) throw notFound('الموظف غير موجود');
    if (body.fullName !== undefined) employee.fullName = body.fullName;
    if (body.nationalId !== undefined) employee.nationalId = body.nationalId;
    if (body.phone !== undefined) employee.phone = body.phone;
    if (body.email !== undefined) employee.email = body.email || undefined;
    if (body.branchId !== undefined) employee.branchId = body.branchId as never;
    if (body.departmentId !== undefined) employee.departmentId = body.departmentId as never;
    if (body.position !== undefined) employee.position = body.position;
    if (body.hireDate !== undefined) employee.hireDate = startOfDay(body.hireDate);
    if (body.salaryMinor !== undefined) employee.salaryMinor = body.salaryMinor;
    if (body.status !== undefined) employee.status = body.status;
    if (body.address !== undefined) employee.address = body.address;
    await employee.save();
    await auditFromRequest(req, 'employee.update', 'Employee', String(employee._id), { after: body });
    ok(res, serializeEmployee(employee.toObject()));
  }),
);

// ---------------------------------------------------------------------------
// الحضور والانصراف
// ---------------------------------------------------------------------------

hrRouter.get(
  '/attendance',
  requirePermission('hr.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.employeeId === 'string' && req.query.employeeId) filter.employeeId = req.query.employeeId;
    if (typeof req.query.from === 'string' && req.query.from) filter.date = { $gte: startOfDay(req.query.from) };
    if (typeof req.query.to === 'string' && req.query.to) {
      filter.date = { ...(filter.date as object), $lte: startOfDay(req.query.to) };
    }
    const [records, total] = await Promise.all([
      AttendanceModel.find(filter)
        .sort({ date: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      AttendanceModel.countDocuments(filter),
    ]);
    const employees = await EmployeeModel.find({ _id: { $in: records.map((r) => r.employeeId) } }).lean();
    const employeeMap = new Map(employees.map((e) => [String(e._id), e]));
    ok(
      res,
      paginated(
        records.map((record) => ({
          id: String(record._id),
          employeeId: String(record.employeeId),
          employeeName: employeeMap.get(String(record.employeeId))?.fullName ?? '',
          date: record.date,
          checkIn: record.checkIn ?? '',
          checkOut: record.checkOut ?? '',
          status: record.status,
          notes: record.notes ?? '',
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

hrRouter.post(
  '/attendance',
  requirePermission('hr.write'),
  asyncHandler(async (req, res) => {
    const body = attendanceSchema.parse(req.body);
    const employee = await EmployeeModel.findById(body.employeeId).lean();
    if (!employee) throw notFound('الموظف غير موجود');
    const date = startOfDay(body.date);
    const existing = await AttendanceModel.findOne({ employeeId: employee._id, date });
    if (existing) throw conflict('تم تسجيل حضور هذا الموظف في نفس اليوم', 'DUPLICATE_KEY');
    const record = await AttendanceModel.create({
      employeeId: employee._id,
      date,
      checkIn: body.checkIn || undefined,
      checkOut: body.checkOut || undefined,
      status: body.status,
      notes: body.notes,
      createdBy: req.user!.id,
    });
    await auditFromRequest(req, 'attendance.create', 'Attendance', String(record._id), { after: body });
    ok(res, { id: String(record._id), ...record.toObject() }, 201);
  }),
);

// ---------------------------------------------------------------------------
// الإجازات
// ---------------------------------------------------------------------------

hrRouter.get(
  '/leaves',
  requirePermission('hr.read'),
  asyncHandler(async (req, res) => {
    const page = parsePage(req);
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    if (typeof req.query.employeeId === 'string' && req.query.employeeId) filter.employeeId = req.query.employeeId;
    const [leaves, total] = await Promise.all([
      LeaveRequestModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page.page - 1) * page.pageSize)
        .limit(page.pageSize)
        .lean(),
      LeaveRequestModel.countDocuments(filter),
    ]);
    const employees = await EmployeeModel.find({ _id: { $in: leaves.map((l) => l.employeeId) } }).lean();
    const employeeMap = new Map(employees.map((e) => [String(e._id), e.fullName]));
    ok(
      res,
      paginated(
        leaves.map((leave) => ({
          id: String(leave._id),
          employeeId: String(leave.employeeId),
          employeeName: employeeMap.get(String(leave.employeeId)) ?? '',
          type: leave.type,
          fromDate: leave.fromDate,
          toDate: leave.toDate,
          days: leave.days,
          reason: leave.reason ?? '',
          status: leave.status,
          decidedByName: leave.decidedByName ?? '',
          decidedAt: leave.decidedAt,
          createdAt: leave.createdAt,
        })),
        total,
        page.page,
        page.pageSize,
      ),
    );
  }),
);

hrRouter.post(
  '/leaves',
  requirePermission('hr.write'),
  asyncHandler(async (req, res) => {
    const body = leaveRequestSchema.parse(req.body);
    const employee = await EmployeeModel.findById(body.employeeId).lean();
    if (!employee) throw notFound('الموظف غير موجود');
    const from = startOfDay(body.fromDate);
    const to = startOfDay(body.toDate);
    if (from > to) throw badRequest('تاريخ البداية يجب أن يسبق تاريخ النهاية', 'INVALID_RANGE');
    const days = Math.floor((to.getTime() - from.getTime()) / 86400000) + 1;
    const leave = await LeaveRequestModel.create({
      employeeId: employee._id,
      type: body.type,
      fromDate: from,
      toDate: to,
      days,
      reason: body.reason,
    });
    await auditFromRequest(req, 'leave.create', 'LeaveRequest', String(leave._id), { after: body });
    ok(res, { id: String(leave._id), ...leave.toObject() }, 201);
  }),
);

hrRouter.post(
  '/leaves/:id/decide',
  requirePermission('hr.write'),
  asyncHandler(async (req, res) => {
    const body = z
      .object({ approve: z.boolean(), note: z.string().trim().max(300).optional() })
      .parse(req.body);
    const leave = await LeaveRequestModel.findById(req.params.id);
    if (!leave) throw notFound('طلب الإجازة غير موجود');
    if (leave.status !== 'pending') throw conflict('تم البت في الطلب مسبقاً', 'REQUEST_ALREADY_DECIDED');
    leave.status = body.approve ? 'approved' : 'rejected';
    leave.decidedBy = req.user!.id as never;
    leave.decidedByName = req.user!.fullName;
    leave.decidedAt = new Date();
    leave.decisionNote = body.note;
    await leave.save();
    await auditFromRequest(req, 'leave.decide', 'LeaveRequest', String(leave._id), { after: body });
    ok(res, { id: String(leave._id), ...leave.toObject() });
  }),
);

// ---------------------------------------------------------------------------
// مسير الرواتب
// ---------------------------------------------------------------------------

hrRouter.get(
  '/payroll',
  requirePermission('hr.read'),
  asyncHandler(async (_req, res) => {
    const runs = await PayrollRunModel.find().sort({ month: -1 }).limit(60).lean();
    ok(
      res,
      runs.map((run) => ({
        id: String(run._id),
        month: run.month,
        totalMinor: run.totalMinor,
        status: run.status,
        notes: run.notes ?? '',
        createdByName: run.createdByName ?? '',
        journalEntryId: run.journalEntryId ? String(run.journalEntryId) : '',
        linesCount: run.lines.length,
        createdAt: run.createdAt,
      })),
    );
  }),
);

hrRouter.get(
  '/payroll/:id',
  requirePermission('hr.read'),
  asyncHandler(async (req, res) => {
    const run = await PayrollRunModel.findById(req.params.id).lean();
    if (!run) throw notFound('مسير الرواتب غير موجود');
    ok(res, {
      id: String(run._id),
      month: run.month,
      totalMinor: run.totalMinor,
      status: run.status,
      notes: run.notes ?? '',
      createdByName: run.createdByName ?? '',
      journalEntryId: run.journalEntryId ? String(run.journalEntryId) : '',
      lines: run.lines.map((line) => ({
        employeeId: String(line.employeeId),
        code: line.code ?? '',
        fullName: line.fullName ?? '',
        baseSalaryMinor: line.baseSalaryMinor,
        deductionsMinor: line.deductionsMinor ?? 0,
        netMinor: line.netMinor,
      })),
      createdAt: run.createdAt,
    });
  }),
);

hrRouter.post(
  '/payroll',
  requirePermission('payroll.run'),
  asyncHandler(async (req, res) => {
    const body = payrollRunSchema.parse(req.body);
    const result = await withTransaction(async (session) => {
      const existing = await PayrollRunModel.findOne({ month: body.month }).session(session).lean();
      if (existing) throw conflict('تم إعداد مسير رواتب لهذا الشهر مسبقاً', 'PAYROLL_ALREADY_RUN');
      const employees = await EmployeeModel.find({ status: 'active' }).sort({ code: 1 }).session(session).lean();
      if (employees.length === 0) throw badRequest('لا يوجد موظفون نشطون لإعداد المسير', 'NO_ACTIVE_EMPLOYEES');
      const lines = employees.map((employee) => ({
        employeeId: employee._id,
        code: employee.code,
        fullName: employee.fullName,
        baseSalaryMinor: employee.salaryMinor ?? 0,
        deductionsMinor: 0,
        netMinor: employee.salaryMinor ?? 0,
      }));
      const totalMinor = lines.reduce((sum, line) => sum + line.netMinor, 0);
      const settings = await getSettings();
      let journalEntryId: unknown;
      if (totalMinor > 0) {
        const expenseAccount = await mappedAccount(settings, 'salariesExpense', session);
        const payableAccount = await mappedAccount(settings, 'salariesPayable', session);
        const journal = await postJournal(
          {
            date: new Date(),
            description: `مسير رواتب شهر ${body.month}`,
            branchId: null,
            lines: [
              { accountId: String(expenseAccount._id), debitMinor: totalMinor, creditMinor: 0, description: 'مصروف الرواتب' },
              { accountId: String(payableAccount._id), debitMinor: 0, creditMinor: totalMinor, description: 'رواتب مستحقة' },
            ],
            sourceType: 'payroll',
            sourceId: body.month,
            idempotencyKey: `payroll-journal:${body.month}`,
            userId: req.user!.id,
            userName: req.user!.fullName,
          },
          { session },
        );
        journalEntryId = journal.entry._id;
      }
      const [run] = await PayrollRunModel.create(
        [
          {
            month: body.month,
            lines,
            totalMinor,
            notes: body.notes,
            status: 'posted',
            journalEntryId,
            createdBy: req.user!.id,
            createdByName: req.user!.fullName,
          },
        ],
        { session },
      );
      return run!.toObject();
    });
    await auditFromRequest(req, 'payroll.run', 'PayrollRun', String(result._id), {
      after: { month: body.month, totalMinor: result.totalMinor },
    });
    ok(res, { id: String(result._id), ...result }, 201);
  }),
);
