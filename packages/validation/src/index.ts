import { z } from "zod";

export const GenderSchema = z.enum(["MALE", "FEMALE"]);
export type GenderInput = z.infer<typeof GenderSchema>;

export const SessionCreateSchema = z.object({
  gender: GenderSchema,
  is18Plus: z.boolean().refine((v) => v === true, {
    message: "You must be 18 years or older to use this platform.",
  }),
  termsAccepted: z.boolean().refine((v) => v === true, {
    message: "You must accept the terms and community guidelines.",
  }),
  countryEligible: z.boolean().default(false),
});
export type SessionCreateInput = z.infer<typeof SessionCreateSchema>;

export const MatchRequestSchema = z.object({
  userId: z.string().uuid(),
  gender: GenderSchema,
  socketId: z.string().min(1),
  countryEligible: z.boolean().default(false),
});
export type MatchRequestInput = z.infer<typeof MatchRequestSchema>;

export const SendMessageSchema = z.object({
  conversationId: z.string().uuid(),
  content: z.string().min(1).max(1000),
});
export type SendMessageInput = z.infer<typeof SendMessageSchema>;

export const ReportUserSchema = z.object({
  targetUserId: z.string().uuid(),
  category: z.enum([
    "HARASSMENT",
    "SEXUAL_HARASSMENT",
    "THREATS",
    "SCAMS",
    "SPAM",
    "IMPERSONATION",
    "SUSPECTED_UNDERAGE",
    "OTHER",
  ]),
  description: z.string().max(1000).optional(),
});
export type ReportUserInput = z.infer<typeof ReportUserSchema>;

export const BlockUserSchema = z.object({
  targetUserId: z.string().uuid(),
});
export type BlockUserInput = z.infer<typeof BlockUserSchema>;

export const NextPartnerSchema = z.object({});
export type NextPartnerInput = z.infer<typeof NextPartnerSchema>;

export const GeoCheckSchema = z.object({
  ip: z.string().ip(),
  countryCode: z.string().length(2),
});
export type GeoCheckInput = z.infer<typeof GeoCheckSchema>;

export const AdminLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});
export type AdminLoginInput = z.infer<typeof AdminLoginSchema>;

export const schemas = {
  gender: GenderSchema,
  sessionCreate: SessionCreateSchema,
  matchRequest: MatchRequestSchema,
  sendMessage: SendMessageSchema,
  reportUser: ReportUserSchema,
  blockUser: BlockUserSchema,
  nextPartner: NextPartnerSchema,
  geoCheck: GeoCheckSchema,
  adminLogin: AdminLoginSchema,
} as const;
