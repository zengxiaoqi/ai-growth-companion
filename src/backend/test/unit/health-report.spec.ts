import { ReportController } from '../../src/modules/report/report.controller';
import { ReportService } from '../../src/modules/report/report.service';

describe('report query contract', () => {
  const service = {
    generateReport: jest.fn(),
    getAbilityTrend: jest.fn(),
    getRecentMasteredSkills: jest.fn(),
  };
  const controller = new ReportController(service as unknown as ReportService);

  beforeEach(() => jest.clearAllMocks());

  it('accepts childId and preserves legacy userId on all report endpoints', async () => {
    await controller.generateReport(undefined, 'weekly', '6');
    expect(service.generateReport).toHaveBeenCalledWith({ userId: 6, period: 'weekly' });
    await controller.generateReport('7');
    expect(service.generateReport).toHaveBeenLastCalledWith({ userId: 7, period: 'weekly' });
    await controller.getAbilityTrend(undefined, '6', '6');
    expect(service.getAbilityTrend).toHaveBeenCalledWith(6, 6);
    await controller.getRecentSkills(undefined, '3', '6');
    expect(service.getRecentMasteredSkills).toHaveBeenCalledWith(6, 3);
  });

  it.each([undefined, '', 'NaN', '0', '-1', '1.2', '6abc', 'Infinity', '9007199254740992', ['6']])(
    'rejects invalid identity %p before calling SQL', async (id) => {
      await expect(controller.generateReport(id as string)).rejects.toMatchObject({ status: 400 });
      expect(service.generateReport).not.toHaveBeenCalled();
    },
  );

  it('rejects conflicting aliases and invalid period/counts', async () => {
    await expect(controller.generateReport('6', 'weekly', '7')).rejects.toMatchObject({ status: 400 });
    await expect(controller.generateReport('6', 'bad' as 'weekly')).rejects.toMatchObject({ status: 400 });
    await expect(controller.getAbilityTrend('6', 'NaN')).rejects.toMatchObject({ status: 400 });
    await expect(controller.getRecentSkills('6', '-1')).rejects.toMatchObject({ status: 400 });
  });
});
