import type { TechnologyConcept, TechnologyMention } from './technologyGraph';
import { batches, mapConcurrent } from './requestQueue';

export async function classifyDisplayTiers(
	concepts: TechnologyConcept[], mentions: TechnologyMention[], chat: (prompt: string) => Promise<unknown>,
	concurrency = 1,
): Promise<TechnologyConcept[]> {
	const result: TechnologyConcept[] = concepts.filter((c) => c.displayTier === 'core' || c.displayTier === 'detail');
	const pending = concepts.filter((c) => c.displayTier !== 'core' && c.displayTier !== 'detail');
	const classified = await mapConcurrent(batches(pending, 40), concurrency, async batch => {
		const prompt = `将技术实体分为个人技术栈的 core 主技能，或 detail 知识细节。只改变展示分层，不删除数据。
输出 JSON {"items":[{"id":"原始id","tier":"core"}]}，必须覆盖每一个输入ID，不得重复ID。
core：领域、具体任务、独立算法/方法、模型/架构、开发框架、编程语言。如计算机视觉、目标检测、LoRA、CNN、Transformer、Self-Attention、PyTorch、Python。
detail：参数、张量维度、变量角色、API成员、层内运算、单个激活函数、指标、现象、实现细节。如 Num Chunk Steps、Rollout Epoch、Q/K/V、torch.mean、nn.Conv2d、stride、ReLU、IoU、梯度消失、感受野、3D Tensor。
不要因为笔记详细讲解某个参数就把参数当成主技能。不要把一个模型中的所有组件都算成独立技能。
不推断用户熟练度；只根据概念本身的层级分类。版本名称保留原节点。不确定选 detail，可以由用户切换到全部证据查看。
输入：${JSON.stringify(batch.map((c) => ({ id: c.id, name: c.name, type: c.type, evidence: mentions.filter((m) => m.conceptId === c.id).slice(0,1).map((m) => m.evidence) })))}`;
		const response = await chat(prompt);
		if (!response || typeof response !== 'object' || !('items' in response) || !Array.isArray(response.items)) throw new Error('Invalid display classification response');
		const tiers = new Map<string, 'core' | 'detail'>();
		for (const value of response.items as unknown[]) {
			if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string' || !('tier' in value) || (value.tier !== 'core' && value.tier !== 'detail') || tiers.has(value.id)) throw new Error('Invalid or repeated classification ID');
			tiers.set(value.id, value.tier);
		}
		if (tiers.size !== batch.length || batch.some((c) => !tiers.has(c.id))) throw new Error('Incomplete display classification');
		return batch.map((c) => ({ ...c, displayTier: tiers.get(c.id)! }));
	});
	result.push(...classified.flat());
	const byId = new Map(result.map((c) => [c.id, c]));
	return concepts.map((c) => byId.get(c.id) ?? c);
}
