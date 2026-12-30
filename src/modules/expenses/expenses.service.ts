import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, FindOptionsWhere, Repository } from 'typeorm';
import { AuthUser } from '@/common/decorators/current-user.decorator';
import { nextDocNumber } from '@/common/utils/doc-number.util';
import { PaymentMode } from '@/common/enums/domain.enum';
import { DEFAULT_EXPENSE_CATEGORIES, Expense, ExpenseCategory } from './expense.entity';

interface CreateExpenseInput {
  date: string;
  category: string;
  amount: number;
  paymentMode?: PaymentMode;
  notes?: string;
}

type UpdateExpenseInput = Partial<CreateExpenseInput>;

@Injectable()
export class ExpensesService {
  constructor(
    @InjectRepository(Expense) private readonly repo: Repository<Expense>,
  ) {}

  list(
    organizationId: string,
    branchId: string,
    filters: { from?: string; to?: string } = {},
  ): Promise<Expense[]> {
    const where: FindOptionsWhere<Expense> = { organizationId, branchId };
    if (filters.from && filters.to) where.date = Between(filters.from, filters.to);
    return this.repo.find({ where, order: { date: 'DESC', createdAt: 'DESC' }, take: 200 });
  }

  async create(user: AuthUser, dto: CreateExpenseInput): Promise<Expense> {
    const organizationId = user.organizationId!;
    const number = await this.nextNumber(organizationId);
    const category = (dto.category?.trim() || ExpenseCategory.MISCELLANEOUS).toLowerCase();
    return this.repo.save(
      this.repo.create({
        organizationId,
        branchId: user.branchId!,
        expenseNumber: number,
        date: dto.date,
        category,
        amount: dto.amount,
        paymentMode: dto.paymentMode ?? PaymentMode.CASH,
        notes: dto.notes,
        createdByUserId: user.id,
      }),
    );
  }

  /** Apply only the supplied fields; the expense number never changes. */
  async update(organizationId: string, id: string, dto: UpdateExpenseInput): Promise<Expense> {
    const expense = await this.findOne(organizationId, id);
    // Optional DTO fields also let null through; treat it as "not supplied".
    expense.date = dto.date ?? expense.date;
    expense.category = dto.category?.trim().toLowerCase() || expense.category;
    expense.amount = dto.amount ?? expense.amount;
    expense.paymentMode = dto.paymentMode ?? expense.paymentMode;
    expense.notes = dto.notes ?? expense.notes;
    return this.repo.save(expense);
  }

  async remove(organizationId: string, id: string): Promise<{ deleted: true }> {
    await this.findOne(organizationId, id);
    await this.repo.delete({ id, organizationId });
    return { deleted: true };
  }

  private async findOne(organizationId: string, id: string): Promise<Expense> {
    const expense = await this.repo.findOne({ where: { id, organizationId } });
    if (!expense) throw new NotFoundException('Expense not found');
    return expense;
  }

  /** Category suggestions: built-in defaults + every category this org has used. */
  async listCategories(organizationId: string): Promise<string[]> {
    const rows = await this.repo
      .createQueryBuilder('e')
      .select('DISTINCT e.category', 'category')
      .where('e.organization_id = :organizationId', { organizationId })
      .getRawMany<{ category: string }>();
    const used = rows.map((r) => r.category).filter(Boolean);
    // Case-insensitive dedupe, keeping first-seen spelling, sorted alphabetically.
    const seen = new Map<string, string>();
    for (const c of [...DEFAULT_EXPENSE_CATEGORIES, ...used]) {
      const key = c.toLowerCase();
      if (!seen.has(key)) seen.set(key, key);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }

  private nextNumber(organizationId: string): Promise<string> {
    return nextDocNumber(this.repo.manager, 'expenses', 'expense_number', 'EXP', organizationId);
  }
}
