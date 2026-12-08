import { Injectable, NotImplementedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AiArtifactShare } from './ai-artifact-share.entity';

@Injectable()
export class AiArtifactSharingService {
  constructor(
    @InjectRepository(AiArtifactShare) private readonly repository: Repository<AiArtifactShare>,
  ) {}

  shared(actorId: number): Promise<{ items: any[] }> {
    throw new NotImplementedException();
  }
  view(actorId: number, id: string): Promise<any> {
    throw new NotImplementedException();
  }
  shares(actorId: number, id: string): Promise<{ items: any[] }> {
    throw new NotImplementedException();
  }
  peers(actorId: number, id: string, query: unknown): Promise<{ items: any[]; nextCursor: number | null }> {
    throw new NotImplementedException();
  }
  share(actorId: number, id: string, body: unknown): Promise<any> {
    throw new NotImplementedException();
  }
  revoke(actorId: number, id: string, recipientId: string): Promise<any> {
    throw new NotImplementedException();
  }
  adminShares(actorId: number, offset?: unknown): Promise<{ items: any[]; nextOffset: number | null }> {
    throw new NotImplementedException();
  }
}
