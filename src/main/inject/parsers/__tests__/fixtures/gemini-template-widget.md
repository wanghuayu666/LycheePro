这里先为你生成一个示例柱状图（季度销售额）：

<TemplateWidget header_title="示例：季度销售额" templateName="bar_chart" component_placeholder_id="im_3f37647ad28b4fbd">
```json
{
  "title": "示例：季度销售额",
  "unit": "万元",
  "activeTab": "year",
  "tabs": {
    "year": [
      { "label": "Q1", "day": "第一季度", "value": 120, "tooltip": "第一季度：120 万元" },
      { "label": "Q2", "day": "第二季度", "value": 158, "tooltip": "第二季度：158 万元" },
      { "label": "Q3", "day": "第三季度", "value": 142, "tooltip": "第三季度：142 万元" },
      { "label": "Q4", "day": "第四季度", "value": 210, "tooltip": "第四季度：210 万元" }
    ]
  },
  "labels": {
    "xAxis": "季度",
    "yAxis": "销售额 (万元)",
    "numberLocale": "zh-CN"
  }
}
```
</TemplateWidget>

如果你有具体的数据、主题或需要多组对比，直接发给我即可替换成你的图表；如果需要导出为本地图片文件，也可以告诉我。
