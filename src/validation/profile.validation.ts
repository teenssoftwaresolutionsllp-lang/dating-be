import { z } from "zod";
import { isAtLeastAge, parseCalendarDate } from "../utils/trustScore";

const dateOfBirthSchema = z
  .string()
  .refine((value) => parseCalendarDate(value) !== null, {
    message: "Invalid date of birth",
  })
  .refine((value) => {
    const parts = parseCalendarDate(value);
    if (!parts) return false;
    const today = new Date();
    const todayTuple = [today.getFullYear(), today.getMonth() + 1, today.getDate()];
    const dobTuple = [parts.year, parts.month, parts.day];
    for (let i = 0; i < 3; i += 1) {
      if (dobTuple[i] < todayTuple[i]) return true;
      if (dobTuple[i] > todayTuple[i]) return false;
    }
    return true;
  }, {
    message: "Date of birth cannot be in the future",
  })
  .refine((value) => isAtLeastAge(value, 18), {
    message: "This app is restricted for you. You must be 18 years or older to use Crushzo.",
  })
  .transform((value) => {
    const parts = parseCalendarDate(value)!;
    const yyyy = parts.year;
    const mm = String(parts.month).padStart(2, "0");
    const dd = String(parts.day).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  });

export const profileUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    dateOfBirth: dateOfBirthSchema.optional(),
    gender: z.string().trim().min(1).max(30).optional(),
    religion: z.string().trim().min(1).max(50).optional(),
    heightCm: z.number().int().min(100).max(250).optional(),
    relationshipStatus: z.string().trim().min(1).max(30).optional(),
    foodPreference: z.string().trim().max(50).optional(),
    drinking: z.string().trim().max(50).optional(),
    smoking: z.string().trim().max(50).optional(),
    vibes: z.array(z.string().trim()).optional(),
    nature: z.array(z.string().trim()).optional(),
    bio: z.string().trim().max(1000).optional(),
    city: z.string().trim().max(120).optional(),
    state: z.string().trim().max(120).optional(),
    country: z.string().trim().max(120).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one profile field is required",
  })
  .transform(({ nature, ...value }) => ({
    ...value,
    ...(value.vibes === undefined && nature !== undefined
      ? { vibes: nature }
      : {}),
  }));
