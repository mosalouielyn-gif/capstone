import { Router, Request, Response } from 'express';
import pool from '../config/db.js';
import { RowDataPacket, ResultSetHeader } from 'mysql2';

const router = Router();

router.get('/', async (req: Request, res: Response) => {
  try {
    const [batches] = await pool.query(`
      SELECT pb.*, p.full_name AS prepared_by_name, a.full_name AS approved_by_name
      FROM payroll_batches pb
      JOIN users p ON p.id = pb.prepared_by
      LEFT JOIN users a ON a.id = pb.approved_by
      ORDER BY pb.period_end DESC
    `);

    const batchesArray = batches as any[];

    if (batchesArray.length > 0) {
      const ids = batchesArray.map(b => b.id);
      const placeholders = ids.map(() => '?').join(',');

      const [slips] = await pool.execute(
        `SELECT ps.*, b.code AS beneficiary_code, b.full_name AS beneficiary_name
         FROM payroll_slips ps
         JOIN beneficiaries b ON b.id = ps.beneficiary_id
         WHERE ps.batch_id IN (${placeholders})`,
        ids
      );

      const slipsArray = slips as any[];

      for (const batch of batchesArray) {
        batch.slips = slipsArray.filter(s => s.batch_id === batch.id);
      }
    }

    res.json(batches);
  } catch (error) {
    console.error('Get payroll error:', error);
    res.status(500).json({ error: 'Failed to fetch payroll batches' });
  }
});

router.post('/', async (req: Request, res: Response) => {
  const connection = await pool.getConnection();
  try {
    const { batch_no, period_start, period_end, prepared_by, slips = [] } = req.body;

    if (!batch_no || !period_start || !period_end || !prepared_by) {
      return res.status(400).json({ error: 'batch_no, period_start, period_end, and prepared_by are required' });
    }

    await connection.beginTransaction();

    const total = slips.reduce((sum: number, s: any) => sum + parseFloat(s.net_amount || 0), 0);

    const [batchResult] = await connection.execute(
      `INSERT INTO payroll_batches (batch_no, period_start, period_end, prepared_by, total_amount)
       VALUES (?, ?, ?, ?, ?)`,
      [batch_no, period_start, period_end, prepared_by, total]
    );

    const batchId = (batchResult as ResultSetHeader).insertId;

    if (slips.length > 0) {
      for (const slip of slips) {
        await connection.execute(
          `INSERT INTO payroll_slips (batch_id, beneficiary_id, gross_amount, credit_deduction, net_amount)
           VALUES (?, ?, ?, ?, ?)`,
          [batchId, slip.beneficiary_id, slip.gross_amount || 0, slip.credit_deduction || 0, slip.net_amount || 0]
        );
      }
    }

    await connection.commit();
    res.json({ id: batchId, total_amount: total });
  } catch (error) {
    await connection.rollback();
    console.error('Create payroll error:', error);
    res.status(500).json({ error: 'Failed to save payroll batch' });
  } finally {
    connection.release();
  }
});

router.put('/', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.query.id as string);
    if (!id) {
      return res.status(400).json({ error: 'id is required' });
    }

    const { status, approved_by } = req.body;
    if (!status) {
      return res.status(400).json({ error: 'status is required' });
    }

    const params: any[] = [status];
    let sql = 'UPDATE payroll_batches SET status = ?';

    if (approved_by) {
      sql += ', approved_by = ?, approved_at = NOW()';
      params.push(approved_by);
    }

    sql += ' WHERE id = ?';
    params.push(id);

    await pool.execute(sql, params);
    res.json({ id });
  } catch (error) {
    console.error('Update payroll error:', error);
    res.status(500).json({ error: 'Failed to update payroll batch' });
  }
});

export default router;
