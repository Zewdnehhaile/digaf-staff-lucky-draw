export type UserRole = "super_admin" | "staff";

export interface AuthUser {
  id: string;
  fullName: string;
  email: string | null;
  phone: string;
  department: string;
  role: UserRole;
  status: "active" | "suspended";
}

export interface BootstrapStatus {
  dbConfigured: boolean;
  dbError?: string;
  needsSuperAdminSetup: boolean;
  allowStaffSelfSignup: boolean;
  bootstrapKeyRequired?: boolean;
}

export interface PrizeConfig {
  id?: string;
  rank: number;
  title: string;
  prizeType: string;
  allocationMode: "fixed" | "percentage";
  fixedAmountEtb: number;
  percentageShare: number;
  computedAmountEtb?: number;
  notes?: string;
}

export interface EventFinancialSummary {
  eventId: string;
  mode: "demo" | "paid";
  status: string;
  entryPriceEtb: number;
  totalVerifiedPayments: number;
  totalEntries: number;
  grossAmountEtb: number;
  simulatedPoolEtb: number;
  effectivePoolBasisEtb: number;
  ownerDeductionPct: number;
  ownerDeductionEtb: number;
  netPrizePoolEtb: number;
  prizes: PrizeConfig[];
  totalAllocatedEtb: number;
  remainingBalanceEtb: number;
  isPoolSufficient: boolean;
  insufficiencyReason: string | null;
}

export interface DrawParticipant {
  entryId: string;
  entryCode: string;
  participantName: string;
}

export interface DrawWinner {
  rank: number;
  entryId: string;
  entryCode: string;
  userId: string;
  participantName: string;
  prizeTitle: string;
  prizeType: string;
  awardedAmountEtb: number;
}

export interface ExecutedDrawResult {
  drawExecutionId: string;
  eventId: string;
  eventTitle: string;
  mode: "demo" | "paid";
  presentationMode: "wheel" | "rolling";
  csprngCommitHash: string;
  participants: DrawParticipant[];
  winners: DrawWinner[];
  financialSummary: {
    totalEntries: number;
    grossAmountEtb: number;
    ownerDeductionPct: number;
    ownerDeductionEtb: number;
    netPrizePoolEtb: number;
    totalAllocatedEtb: number;
    remainingBalanceEtb: number;
  };
  executedAt: string;
}
