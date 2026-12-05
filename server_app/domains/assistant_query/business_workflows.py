"""Dispatch business questions whose conclusions require several related facts."""

from .business_routes import direct_plan
from .compare_periods import comparison_answer
from .feedback_records import local_feedback_follow_up, local_feedback_metric_plan, local_numbered_feedback_follow_up
from .quality_readouts import quality_answer
from .query_refinement import local_date_follow_up, local_group_follow_up
from .record_chains import record_chain_answer
from .verified_readouts import direct_readout, local_readout_follow_up

WORKFLOW_GUIDE = """
先识别用户询问的业务事件、对象、时间、单位和所求结果，再选授权来源。对简称和省略用当前问题与已核实的范围核对。
无法仅凭用户语气推断因果。只有业务记录才可支持原因；分解贡献时说明各组的实测差额。
涉及对比变化时，用 intent.kind=period_comparison，让站内从问题和已确认的范围核实两个期间。
metric 选 receipt_events（接收次数）、receipt_cages（笼）、receipt_animals（核实只数）、placement_events、
service_fees、feeding_payable、feeding_gross、feeding_support、reimbursements、feedback 或 inspection_events。
breakdown 随来源选 room、facility、module、supplier、pi、species、service、kind 或 source。金额和差额由系统核算。
问批次接收后是否进房、检疫做了检测是否出了报告、巡检异常如何处置时，用
{"intent":{"kind":"record_chain","chain":"receipt_placement|quarantine_reports|inspection_actions",
"identifier":"用户明确给出的原编号","view":"overview|pending|completed|missing"}}。枚举值单选，
没有指明编号时省略 identifier；独立的问题不借用上一轮批号。两种均有证据的口径可以分别展示。
用户查某月填表的房间、登记人、伦理等表头字段时，直接从 quantity_sheets 投影所问列；只有问动物结余才取在养统计。
普通查数和查单个来源字段继续使用现有查询格式。
"""


def workflow_answer(
    actor, question, today, *, dialogue, context, room_id, page_room_id, database_path, progress, intent=None
):
    options = {
        "dialogue": dialogue,
        "room_id": room_id,
        "database_path": database_path,
        "progress": progress,
        "intent": intent,
    }
    kind = intent.get("kind") if intent is not None else None
    if kind is None and (
        quality := quality_answer(
            actor, question, today, database_path=database_path, room_id=room_id, progress=progress
        )
    ):
        return quality
    if kind in (None, "period_comparison"):
        comparison = comparison_answer(actor, question, today, context=context, page_room_id=page_room_id, **options)
        if comparison is not None:
            return comparison
    if kind in (None, "record_chain"):
        return record_chain_answer(actor, question, today, **options)
    return None


def local_query_plan(actor, question, today, catalog, grounding, *, standalone, dialogue, room_id, database_path):
    if feedback_metric := local_feedback_metric_plan(question, dialogue, catalog):
        return feedback_metric
    if standalone:
        room_name = grounding.room.name if grounding and grounding.room.mentioned else None
        return direct_plan(question, catalog, today) or direct_readout(question, catalog, today, room_name=room_name)
    if grounding and dialogue and dialogue.get("queryToken"):
        options = {"room_id": room_id, "database_path": database_path}
        return (
            local_numbered_feedback_follow_up(actor, dialogue, question, **options)
            or local_date_follow_up(question, grounding.periods, actor=actor, dialogue=dialogue, **options)
            or local_feedback_follow_up(actor, dialogue, question, **options)
            or local_group_follow_up(actor, dialogue, question, **options)
            or local_readout_follow_up(actor, dialogue, question, **options)
        )
    return None
