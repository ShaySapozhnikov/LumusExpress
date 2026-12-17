
import { db } from "./mongoClient";
import { ActivityReportDoc, AppliedState } from "../typeModels/lumusModels";
import { isDuplicateKeyError } from "./tokenUtils";

const reports = db.collection<ActivityReportDoc>("activity_reports");

type IncomingReport = Omit<ActivityReportDoc, "applied" | "receivedAt">;

const MAX_TOP_DISTRACTIONS = 5;

function assertValidReport(report: IncomingReport): void {
  for (const field of ["accountId", "deviceId"] as const) {
    if (typeof report[field] !== "string" || report[field].length === 0) {
      throw new TypeError(`${field} must be a non-empty string`);
    }
  }
  if (!(report.hourStart instanceof Date) || Number.isNaN(report.hourStart.getTime())) {
    throw new TypeError("hourStart must be a valid Date");
  }
  for (const field of ["productiveMinutes", "distractingMinutes", "neutralMinutes"] as const) {
    if (!Number.isInteger(report[field]) || report[field] < 0) {
      throw new RangeError(`${field} must be a non-negative integer`);
    }
  }
  if (!Number.isInteger(report.distractingStreakMinutes) || report.distractingStreakMinutes < 0) {
    throw new RangeError("distractingStreakMinutes must be a non-negative integer");
  }
  if (!Array.isArray(report.topDistractions) || report.topDistractions.length > MAX_TOP_DISTRACTIONS) {
    throw new RangeError(`topDistractions must be an array of at most ${MAX_TOP_DISTRACTIONS} entries`);
  }
  for (const entry of report.topDistractions) {
    if (typeof entry?.domain !== "string" || !Number.isInteger(entry.minutes) || entry.minutes < 0) {
      throw new TypeError("topDistractions entries must be { domain: string, minutes: integer }");
    }
  }
}

// {
//   "reports": [
//     {
//       "hourStart": "2026-12-17T13:00:00Z",
//       "productiveMinutes": 41,
//       "distractingMinutes": 10,
//       "neutralMinutes": 9,
//       "topDistractions": [
//         { "domain": "youtube.com", "minutes": 7 },
//         { "domain": "reddit.com", "minutes": 3 }
//       ],
//       "distractingStreakMinutes": 0
//     },
//     {
//       "hourStart": "2026-12-17T14:00:00Z",
//       "productiveMinutes": 30,
//       "distractingMinutes": 12,
//       "neutralMinutes": 5,
//       "topDistractions": [{ "domain": "youtube.com", "minutes": 9 }],
//       "distractingStreakMinutes": 3
//     }
//   ]
// }
export async function upsertHourlyReport(
  report: IncomingReport
): Promise<{ previous: ActivityReportDoc | null }> {
  assertValidReport(report);

  const key = { accountId: report.accountId, deviceId: report.deviceId, hourStart: report.hourStart };
  const update = {
    // Whitelist passed ends up in the database.
    $set: {
      productiveMinutes: report.productiveMinutes,
      distractingMinutes: report.distractingMinutes,
      neutralMinutes: report.neutralMinutes,
      distractingStreakMinutes: report.distractingStreakMinutes,
      topDistractions: report.topDistractions.map(({ domain, minutes }) => ({ domain, minutes })),
      receivedAt: new Date(),
    },
    $setOnInsert: { applied: null },
  };

  let previous: ActivityReportDoc | null;
  try {
    previous = await reports.findOneAndUpdate(key, update, {
      upsert: true,
      returnDocument: "before",
      projection: { _id: 0 },
    });
  } catch (error) {

    // the loser retries as a plain update.
    if (!isDuplicateKeyError(error)) throw error;
    previous = await reports.findOneAndUpdate(key, update, { returnDocument: "before", projection: { _id: 0 } });
  }

  return { previous };
}


export async function getRecentReports(accountId: string, sinceHours: number): Promise<ActivityReportDoc[]> {
  if (typeof accountId !== "string" || accountId.length === 0) return [];
  if (typeof sinceHours !== "number" || !Number.isFinite(sinceHours) || sinceHours <= 0) {
    throw new RangeError("sinceHours must be a positive number");
  }

  const since = new Date(Date.now() - sinceHours * 60 * 60 * 1000);
  return reports
    .find({ accountId, hourStart: { $gte: since } }, { projection: { _id: 0 } })
    .sort({ hourStart: -1 })
    .toArray();
}


export async function compareAndSetApplied(
  accountId: string,
  deviceId: string,
  hourStart: Date,
  expected: AppliedState | null,
  next: AppliedState
): Promise<boolean> {
  if (typeof accountId !== "string" || accountId.length === 0 ||
      typeof deviceId !== "string" || deviceId.length === 0 ||
      !(hourStart instanceof Date) || Number.isNaN(hourStart.getTime())) {
    throw new TypeError("compareAndSetApplied: invalid arguments");
  }
  // `applied: null` also matches a missing field (rows written before this field existed).
  const condition = expected
    ? {
        "applied.petId": expected.petId,
        "applied.productiveMinutes": expected.productiveMinutes,
        "applied.distractingMinutes": expected.distractingMinutes,
      }
    : { applied: null };

  const result = await reports.updateOne(
    { accountId, deviceId, hourStart, ...condition },
    { $set: { applied: { petId: next.petId, productiveMinutes: next.productiveMinutes, distractingMinutes: next.distractingMinutes } } }
  );
  return result.modifiedCount === 1;
}
