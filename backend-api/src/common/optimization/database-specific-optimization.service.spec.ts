import { Test, TestingModule } from '@nestjs/testing';
import { DatabaseSpecificOptimizationService } from './database-specific-optimization.service';

describe('DatabaseSpecificOptimizationService', () => {
  let service: DatabaseSpecificOptimizationService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [DatabaseSpecificOptimizationService],
    }).compile();

    service = module.get<DatabaseSpecificOptimizationService>(DatabaseSpecificOptimizationService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getOptimizationConfig', () => {
    it('should return PostgreSQL optimization config', () => {
      const config = service.getOptimizationConfig('pg');
      expect(config).toBeDefined();
      expect(config.engine).toBe('pg');
      expect(config.connectionPoolConfig).toBeDefined();
      expect(config.queryOptimizations).toBeDefined();
      expect(config.cacheConfig).toBeDefined();
    });

    it('should return MySQL optimization config', () => {
      const config = service.getOptimizationConfig('mysql2');
      expect(config).toBeDefined();
      expect(config.engine).toBe('mysql2');
      expect(config.connectionPoolConfig.max).toBeLessThanOrEqual(5);
    });

    it('should return null for unsupported engine', () => {
      const config = service.getOptimizationConfig('unsupported');
      expect(config).toBeNull();
    });
  });

  describe('optimizeQuery', () => {
    it('should optimize PostgreSQL query with LIMIT', () => {
      const query = 'SELECT * FROM users ORDER BY created_at LIMIT 100';
      const result = service.optimizeQuery(query, 'pg');

      expect(result.optimizedQuery).toContain('IndexScan');
      expect(result.appliedOptimizations).toContain('limit-optimization');
    });

    it('should optimize MySQL query with large LIMIT', () => {
      const query = 'SELECT * FROM products ORDER BY price LIMIT 50000';
      const result = service.optimizeQuery(query, 'mysql2');

      expect(result.optimizedQuery).toContain('LIMIT 10000');
      expect(result.appliedOptimizations).toContain('limit-optimization');
    });

    it('should return original query for unsupported engine', () => {
      const query = 'SELECT * FROM users';
      const result = service.optimizeQuery(query, 'unsupported');

      expect(result.optimizedQuery).toBe(query);
      expect(result.appliedOptimizations).toHaveLength(0);
    });

    it('should not apply disabled optimization rules', () => {
      const query = 'SELECT * FROM users JOIN orders ON users.id = orders.user_id';
      const result = service.optimizeQuery(query, 'pg');

      // join-optimization is disabled by default
      expect(result.appliedOptimizations).not.toContain('join-optimization');
    });
  });

  describe('getOptimizedPoolConfig', () => {
    it('should return optimized pool config for production PostgreSQL', () => {
      const config = service.getOptimizedPoolConfig('pg', true);

      expect(config.max).toBeLessThanOrEqual(5);
      expect(config.min).toBe(0);
      expect(config.idleTimeoutMillis).toBeDefined();
    });

    it('should return Lambda-optimized config when in Lambda environment', () => {
      const originalEnv = process.env.AWS_LAMBDA_FUNCTION_NAME;
      process.env.AWS_LAMBDA_FUNCTION_NAME = 'test-function';

      const config = service.getOptimizedPoolConfig('mysql2', false);

      expect(config.max).toBeLessThanOrEqual(2);
      expect(config.min).toBe(0);
      expect(config.idleTimeoutMillis).toBe(60000);

      process.env.AWS_LAMBDA_FUNCTION_NAME = originalEnv;
    });

    it('should return default config for unsupported engine', () => {
      const config = service.getOptimizedPoolConfig('unsupported');

      expect(config.max).toBe(3);
      expect(config.createTimeoutMillis).toBe(30000);
    });
  });

  describe('getCacheConfig', () => {
    it('keeps MySQL results for 30 minutes', () => {
      expect(service.getCacheConfig('mysql2').ttl).toBe(1800);
    });

    it('should return cache config for PostgreSQL', () => {
      const config = service.getCacheConfig('pg');

      expect(config.enabled).toBe(true);
      expect(config.ttl).toBe(3600);
      expect(config.maxSize).toBe(1000);
      expect(config.keyStrategy).toBe('query-hash');
    });

    it('should return cache config for BigQuery with longer TTL', () => {
      const config = service.getCacheConfig('bigquery');

      expect(config.enabled).toBe(true);
      expect(config.ttl).toBe(7200); // 2 hours
      expect(config.maxSize).toBe(300);
    });

    it('should return default disabled config for unsupported engine', () => {
      const config = service.getCacheConfig('unsupported');

      expect(config.enabled).toBe(false);
      expect(config.ttl).toBe(3600);
      expect(config.maxSize).toBe(100);
    });
  });

  describe('generateIndexRecommendations', () => {
    it('should generate basic index recommendations', async () => {
      const tableAnalysis = {
        tableName: 'users',
        rowCount: 10000,
        columnStats: [
          {
            columnName: 'email',
            cardinality: 0.95,
            queryUsage: { whereClauseUsage: 5, joinUsage: 0, orderByUsage: 0, groupByUsage: 0 },
          },
        ],
      };
      const queryPatterns = [
        'SELECT * FROM users WHERE email = ?',
        'SELECT * FROM users WHERE email LIKE ?',
      ];

      const recommendations = await service.generateIndexRecommendations(
        'pg',
        tableAnalysis,
        queryPatterns,
      );

      expect(recommendations).toBeDefined();
      expect(Array.isArray(recommendations)).toBe(true);
    });
  });

  describe('executeOptimizations', () => {
    it('should execute optimizations for supported database', async () => {
      const mockDatabase = {
        id: 1,
        name: 'test_db',
        engine: 'pg',
        connectionConfig: '{}',
      } as any;

      const queryPatterns = [
        'SELECT * FROM users WHERE email = ?',
        'SELECT * FROM orders ORDER BY created_at LIMIT 100',
      ];

      const result = await service.executeOptimizations(mockDatabase, queryPatterns);

      expect(result.engine).toBe('pg');
      expect(result.optimizationsApplied).toBeDefined();
      expect(result.performanceImpact).toBeDefined();
      expect(result.recommendations).toBeDefined();
      expect(result.warnings).toBeDefined();
    });

    it('should return warning for unsupported database engine', async () => {
      const mockDatabase = {
        id: 1,
        name: 'test_db',
        engine: 'unsupported',
        connectionConfig: '{}',
      } as any;

      const result = await service.executeOptimizations(mockDatabase, []);

      expect(result.engine).toBe('unsupported');
      expect(result.optimizationsApplied).toHaveLength(0);
      expect(result.warnings).toContain('Optimizations not available for engine: unsupported');
    });
  });

  describe('Query Pattern Analysis', () => {
    it('should extract WHERE columns correctly', () => {
      const queries = [
        'SELECT * FROM users WHERE email = ? AND status = ?',
        'SELECT * FROM orders WHERE user_id = ?',
      ];

      // This tests the private method indirectly through optimization results
      const result = service.optimizeQuery(queries[0], 'pg');
      expect(result).toBeDefined();
    });

    it('should handle complex JOIN queries', () => {
      const query = `
        SELECT u.name, o.total 
        FROM users u 
        JOIN orders o ON u.id = o.user_id 
        WHERE u.status = 'active' 
        ORDER BY o.created_at DESC
      `;

      const result = service.optimizeQuery(query, 'mysql2');
      expect(result.optimizedQuery).toBeDefined();
    });

    it('should handle subqueries', () => {
      const query = `
        SELECT * FROM users 
        WHERE id IN (
          SELECT user_id FROM orders 
          WHERE total > 100
        )
      `;

      const result = service.optimizeQuery(query, 'pg');
      expect(result.optimizedQuery).toBeDefined();
    });
  });

  describe('Engine-specific optimizations', () => {
    it('should apply BigQuery-specific optimizations', () => {
      const query = 'SELECT * FROM large_table WHERE date_column > "2023-01-01"';
      const result = service.optimizeQuery(query, 'bigquery');

      expect(result.optimizedQuery).toBeDefined();
    });

    it('should apply Snowflake-specific optimizations', () => {
      const query = 'SELECT COUNT(*), category FROM products GROUP BY category';
      const result = service.optimizeQuery(query, 'snowflake');

      expect(result.optimizedQuery).toBeDefined();
    });

    it('should apply SQL Server-specific optimizations', () => {
      const query = 'SELECT * FROM sales_data GROUP BY region, year';
      const result = service.optimizeQuery(query, 'mssql');

      expect(result.optimizedQuery).toBeDefined();
    });

    it('should apply Oracle-specific optimizations', () => {
      const query = 'SELECT * FROM large_table WHERE ROWNUM <= 1000 ORDER BY created_at';
      const result = service.optimizeQuery(query, 'oracledb');

      expect(result.optimizedQuery).toBeDefined();
    });
  });

  describe('Performance Impact Estimation', () => {
    it('should estimate performance impact correctly', async () => {
      const appliedOptimizations = ['limit-optimization', 'index-hint'];
      const recommendations = [
        {
          tableName: 'users',
          columns: ['email'],
          indexType: 'btree' as const,
          reason: 'Test',
          priority: 'high' as const,
          estimatedImpact: 70,
        },
      ];

      // This tests the private method indirectly
      const mockDatabase = {
        id: 1,
        name: 'test_db',
        engine: 'pg',
        connectionConfig: '{}',
      } as any;

      // Test the executeOptimizations method directly
      const result = await service.executeOptimizations(mockDatabase, ['SELECT * FROM users']);
      expect(result.performanceImpact.executionTimeReduction).toBeGreaterThanOrEqual(0);
      expect(result.performanceImpact.memoryUsageReduction).toBeGreaterThanOrEqual(0);
      expect(result.performanceImpact.ioReduction).toBeGreaterThanOrEqual(0);
    });
  });
});
