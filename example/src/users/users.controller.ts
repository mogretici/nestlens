import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AbilityGuard, RequireAbility } from '../authorization/ability.guard';
import { CreateUserInput } from './dto/create-user.input';
import { UpdateUserInput } from './dto/update-user.input';
import { User } from './user.entity';
import { UsersService } from './users.service';

@ApiTags('users')
@Controller('users')
@UseGuards(AbilityGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Get all users' })
  findAll(): Promise<User[]> {
    return this.usersService.findAll();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a user by ID, through the cache' })
  @ApiResponse({ status: 404, description: 'User not found.' })
  findOne(@Param('id', ParseIntPipe) id: number): Promise<User> {
    return this.usersService.findOne(id);
  }

  @Post()
  @ApiOperation({ summary: 'Create a user; sends a welcome mail' })
  @ApiResponse({ status: 409, description: 'The email is taken.' })
  create(@Body() body: CreateUserInput): Promise<User> {
    return this.usersService.create(body);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a user' })
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateUserInput,
  ): Promise<User> {
    return this.usersService.update(id, body);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Patch a user' })
  patch(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateUserInput,
  ): Promise<User> {
    return this.usersService.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAbility({ gate: 'UserPolicy', action: 'delete', subject: 'User' })
  @ApiOperation({ summary: 'Delete a user; admins only (x-user-id)' })
  @ApiResponse({ status: 403, description: 'Not an admin.' })
  remove(@Param('id', ParseIntPipe) id: number): Promise<void> {
    return this.usersService.remove(id);
  }
}
