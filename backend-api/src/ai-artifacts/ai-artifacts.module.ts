import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiArtifactCommentService } from './ai-artifact-comment.service';
import { AiArtifactCommentsController } from './ai-artifact-comments.controller';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsController } from './ai-artifacts.controller';
import { AiArtifactsService } from './ai-artifacts.service';

@Module({
  imports: [TypeOrmModule.forFeature([AiArtifact, AiArtifactShare, AiArtifactVersion])],
  controllers: [AiArtifactsController, AiArtifactCommentsController],
  providers: [AiArtifactsService, AiArtifactSharingService, AiArtifactCommentService, JwtService],
  exports: [AiArtifactsService, AiArtifactSharingService, AiArtifactCommentService],
})
export class AiArtifactsModule {}
