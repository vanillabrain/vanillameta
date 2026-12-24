import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiArtifactCommentService } from './ai-artifact-comment.service';
import { AiArtifactCommentsController } from './ai-artifact-comments.controller';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactLinkController, AiArtifactsController } from './ai-artifacts.controller';
import { AiArtifactsService } from './ai-artifacts.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([AiArtifact, AiArtifactLink, AiArtifactShare, AiArtifactVersion]),
  ],
  controllers: [AiArtifactsController, AiArtifactLinkController, AiArtifactCommentsController],
  providers: [AiArtifactsService, AiArtifactSharingService, AiArtifactCommentService, JwtService],
  exports: [AiArtifactsService, AiArtifactSharingService, AiArtifactCommentService],
})
export class AiArtifactsModule {}
