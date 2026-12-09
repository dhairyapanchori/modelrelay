import { Prisma, type PrismaClient } from '@prisma/client';
import type { CreatePricingRequest, PricingResponse } from '@modelrelay/contracts';
import { ConflictError } from '@modelrelay/core';
import { formatUsd } from './cost-calculator.js';

export interface PricingRecord {
  id: string;
  providerId: string;
  modelId: string;
  inputPricePerMillion: Prisma.Decimal;
  outputPricePerMillion: Prisma.Decimal;
  currency: string;
  version: string;
  effectiveAt: Date;
  isActive: boolean;
  createdAt: Date;
}

export interface CreatePricingData {
  providerId: string;
  modelId: string;
  inputPricePerMillion: Prisma.Decimal;
  outputPricePerMillion: Prisma.Decimal;
  currency: string;
  version: string;
  effectiveAt: Date;
}

export interface PricingRepository {
  createNewActiveVersion(data: CreatePricingData): Promise<PricingRecord>;
  listAll(): Promise<PricingRecord[]>;
  findActive(providerId: string, modelId: string): Promise<PricingRecord | null>;
  findById(id: string): Promise<PricingRecord | null>;
}

export class PrismaPricingRepository implements PricingRepository {
  constructor(private readonly prisma: PrismaClient) {}

  public async createNewActiveVersion(data: CreatePricingData): Promise<PricingRecord> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.modelPricing.updateMany({
          where: {
            providerId: data.providerId,
            modelId: data.modelId,
            isActive: true,
          },
          data: { isActive: false },
        });

        return tx.modelPricing.create({
          data: {
            providerId: data.providerId,
            modelId: data.modelId,
            inputPricePerMillion: data.inputPricePerMillion,
            outputPricePerMillion: data.outputPricePerMillion,
            currency: data.currency,
            version: data.version,
            effectiveAt: data.effectiveAt,
            isActive: true,
          },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictError(
          `Pricing version "${data.version}" already exists for ${data.providerId}/${data.modelId}`,
        );
      }
      throw error;
    }
  }

  public async listAll(): Promise<PricingRecord[]> {
    return this.prisma.modelPricing.findMany({
      orderBy: [{ providerId: 'asc' }, { modelId: 'asc' }, { createdAt: 'desc' }],
    });
  }

  public async findActive(providerId: string, modelId: string): Promise<PricingRecord | null> {
    return this.prisma.modelPricing.findFirst({
      where: {
        providerId,
        modelId,
        isActive: true,
      },
    });
  }

  public async findById(id: string): Promise<PricingRecord | null> {
    return this.prisma.modelPricing.findUnique({ where: { id } });
  }
}

export function toPricingResponse(record: PricingRecord): PricingResponse {
  return {
    id: record.id,
    providerId: record.providerId,
    modelId: record.modelId,
    inputPricePerMillion: formatUsd(record.inputPricePerMillion),
    outputPricePerMillion: formatUsd(record.outputPricePerMillion),
    currency: record.currency,
    version: record.version,
    effectiveAt: record.effectiveAt.toISOString(),
    isActive: record.isActive,
    createdAt: record.createdAt.toISOString(),
  };
}

export class PricingService {
  constructor(private readonly repository: PricingRepository) {}

  public async createPricingVersion(input: CreatePricingRequest): Promise<PricingResponse> {
    const record = await this.repository.createNewActiveVersion({
      providerId: input.providerId,
      modelId: input.modelId,
      inputPricePerMillion: new Prisma.Decimal(input.inputPricePerMillion),
      outputPricePerMillion: new Prisma.Decimal(input.outputPricePerMillion),
      currency: input.currency,
      version: input.version,
      effectiveAt: input.effectiveAt ? new Date(input.effectiveAt) : new Date(),
    });
    return toPricingResponse(record);
  }

  public async listPricing(): Promise<PricingResponse[]> {
    const records = await this.repository.listAll();
    return records.map(toPricingResponse);
  }

  public async getActivePricing(
    providerId: string,
    modelId: string,
  ): Promise<PricingRecord | null> {
    return this.repository.findActive(providerId, modelId);
  }
}
