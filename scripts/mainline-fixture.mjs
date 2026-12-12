// A small authored fixture. Live checks use actual notes separately.
export const storyInput = {goal:'完成可复现的图像分割实验与论文初稿',hero:'星图研究者',style:'科研冒险',paths:['研究/实验计划.md']};
export const storyNote = {path:'研究/实验计划.md',hash:'fixture-hash',text:'我计划复现 U-Net，先整理训练集、验证集和测试集。评价指标采用 Dice 和 IoU。之后记录对照实验，并完成论文初稿。'};
export const storyResponse = {
 title:'穿越像素迷雾',premise:'你是星图研究者，正准备穿过尚未标注的像素星云。笔记是一份航图，而实验将成为前行的路标。',
 chapters:[
  {title:'校准航图',narrative:'出发前，你需要校准实验坐标，确认每片数据所在的星区。',quests:[
   {title:'划分数据星区',action:'整理训练、验证和测试集，记录划分规则并检查数据泄漏。',acceptance:'保存一份可复用的数据划分清单与检查记录。',kind:'main',evidence:{path:storyNote.path,quote:'先整理训练集、验证集和测试集'}},
   {title:'探索评价罗盘',action:'整理 Dice 与 IoU 的含义，计算一个简单示例。',acceptance:'笔记中保留两项指标的计算示例。',kind:'side',evidence:{path:storyNote.path,quote:'评价指标采用 Dice 和 IoU'}}]},
  {title:'点亮基线灯塔',narrative:'有了可靠的航图，你可以开始点亮第一座基线灯塔。',quests:[
   {title:'复现基线',action:'运行 U-Net 基线，记录配置、随机种子和结果。',acceptance:'保留可运行的配置与一次完整评估记录。',kind:'main',evidence:{path:storyNote.path,quote:'我计划复现 U-Net'}},
   {title:'收集失误样本',action:'选择几张预测不佳的图片，记录可能原因。',acceptance:'整理一组失败案例及观察。',kind:'side'}]},
  {title:'归档远征',narrative:'最后，将实验线索组织成可检查、可复现的文字。',quests:[
   {title:'完成初稿',action:'整理实验表格、方法和局限，完成论文初稿。',acceptance:'初稿包含方法、对照结果与局限说明。',kind:'main'}]},
 ]};
