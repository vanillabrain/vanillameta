import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { BiModule } from '../bi/bi.module';
import { AiArtifactCommentService } from './ai-artifact-comment.service';
import { AiArtifactCommentsController } from './ai-artifact-comments.controller';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifactWriterService } from './ai-artifact-writer.service';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactLinkController, AiArtifactsController } from './ai-artifacts.controller';
import { AiArtifactsService } from './ai-artifacts.service';

@Module({
  imports: [
    AiModule,
    BiModule,
    TypeOrmModule.forFeature([
      AiArtifact,
      AiArtifactLink,
      AiArtifactShare,
      AiArtifactTurn,
      AiArtifactVersion,
      AiArtifactWeek,
    ]),
  ],
  controllers: [AiArtifactsController, AiArtifactLinkController, AiArtifactCommentsController],
  providers: [
    AiArtifactsService,
    AiArtifactSharingService,
    AiArtifactCommentService,
    AiArtifactWriterService,
    JwtService,
  ],
  exports: [AiArtifactsService, AiArtifactSharingService, AiArtifactCommentService],
})
export class AiArtifactsModule {}
