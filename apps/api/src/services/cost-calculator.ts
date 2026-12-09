import { Prisma } from '@prisma/client';

export type DecimalInput = Prisma.Decimal | string | number;

export const COST_DECIMAL_SCALE = 8;

export interface CostCalculationInput {
  inputTokens: number;
  outputTokens: number;
  inputPricePerMillion: DecimalInput;
  outputPricePerMillion: DecimalInput;
}

export interface CostBreakdown {
  inputCost: Prisma.Decimal;
  outputCost: Prisma.Decimal;
  totalCost: Prisma.Decimal;
}

const ONE_MILLION = new Prisma.Decimal(1_000_000);
const BPS_BASE = new Prisma.Decimal(10_000);

export function toDecimal(value: DecimalInput): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

export function formatUsd(value: Prisma.Decimal): string {
  return value
    .toDecimalPlaces(COST_DECIMAL_SCALE, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(COST_DECIMAL_SCALE);
}

export function calculateUsageCost(input: CostCalculationInput): CostBreakdown {
  const inputPrice = new Prisma.Decimal(input.inputPricePerMillion);
  const outputPrice = new Prisma.Decimal(input.outputPricePerMillion);

  const inputCost = new Prisma.Decimal(input.inputTokens).div(ONE_MILLION).mul(inputPrice);
  const outputCost = new Prisma.Decimal(input.outputTokens).div(ONE_MILLION).mul(outputPrice);
  const totalCost = inputCost
    .add(outputCost)
    .toDecimalPlaces(COST_DECIMAL_SCALE, Prisma.Decimal.ROUND_HALF_UP);

  return {
    inputCost: inputCost.toDecimalPlaces(COST_DECIMAL_SCALE, Prisma.Decimal.ROUND_HALF_UP),
    outputCost: outputCost.toDecimalPlaces(COST_DECIMAL_SCALE, Prisma.Decimal.ROUND_HALF_UP),
    totalCost,
  };
}

export function applySafetyBufferBps(amount: Prisma.Decimal, bufferBps: number): Prisma.Decimal {
  const multiplier = new Prisma.Decimal(10_000 + bufferBps).div(BPS_BASE);
  return amount.mul(multiplier).toDecimalPlaces(COST_DECIMAL_SCALE, Prisma.Decimal.ROUND_HALF_UP);
}
