import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsController } from './ai-artifacts.controller';
import { AiArtifactsService } from './ai-artifacts.service';

@Module({
  imports: [TypeOrmModule.forFeature([AiArtifact, AiArtifactShare, AiArtifactVersion])],
  controllers: [AiArtifactsController],
  providers: [AiArtifactsService, AiArtifactSharingService, JwtService],
  exports: [AiArtifactsService, AiArtifactSharingService],
})
export class AiArtifactsModule {}
