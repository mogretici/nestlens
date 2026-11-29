import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { User } from '../users/user.entity';

/** The user the `x-user-id` header names, if it names one. */
@Injectable()
export class CurrentUserResolver {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  async fromRequest(request: Request): Promise<User | undefined> {
    const header = request.header('x-user-id');
    const id = Number(header);
    if (!header || !Number.isInteger(id)) return undefined;

    return (await this.users.findOneBy({ id })) ?? undefined;
  }
}
