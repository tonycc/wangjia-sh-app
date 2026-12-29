import {
  getErrorMessage,
  submitConsultLead,
} from "../../services/api";
import { getSession } from "../../services/session";

Page({
  data: {
    city: "",
    contactName: "",
    errorMessage: "",
    floorPlanSnapshotId: "",
    note: "",
    phone: "",
    renderJobId: "",
    styleTemplateId: "",
    submitting: false,
  },

  onLoad(options: Record<string, string | undefined>) {
    const phone = getSession()?.phone;
    const patch: Record<string, string> = {};
    if (phone) patch.phone = phone;
    if (options.render_job_id) patch.renderJobId = decodeURIComponent(options.render_job_id);
    if (options.floor_plan_snapshot_id) {
      patch.floorPlanSnapshotId = decodeURIComponent(options.floor_plan_snapshot_id);
    }
    if (options.style_template_id) {
      patch.styleTemplateId = decodeURIComponent(options.style_template_id);
    }
    if (Object.keys(patch).length > 0) {
      this.setData(patch);
    }
  },

  handleContactNameInput(event: WechatMiniprogram.Input) {
    this.setData({ contactName: String(event.detail.value) });
  },

  handlePhoneInput(event: WechatMiniprogram.Input) {
    this.setData({ phone: String(event.detail.value) });
  },

  handleCityInput(event: WechatMiniprogram.Input) {
    this.setData({ city: String(event.detail.value) });
  },

  handleNoteInput(event: WechatMiniprogram.Input) {
    this.setData({ note: String(event.detail.value) });
  },

  async handleSubmit() {
    const contactName = this.data.contactName.trim();
    const phone = this.data.phone.trim();
    const city = this.data.city.trim();
    const note = this.data.note.trim();

    if (!contactName) {
      this.setData({ errorMessage: "请输入联系人" });
      return;
    }

    if (!/^1\d{10}$/.test(phone)) {
      this.setData({ errorMessage: "请输入 11 位手机号" });
      return;
    }

    if (!city) {
      this.setData({ errorMessage: "请输入城市" });
      return;
    }

    this.setData({
      errorMessage: "",
      submitting: true,
    });

    try {
      await submitConsultLead({
        city,
        contact_name: contactName,
        floor_plan_snapshot_id: this.data.floorPlanSnapshotId || undefined,
        note: note || undefined,
        phone,
        render_job_id: this.data.renderJobId || undefined,
        style_template_id: this.data.styleTemplateId || undefined,
      });

      wx.redirectTo({
        url: "/pages/lead-success/index",
      });
    } catch (error) {
      this.setData({
        errorMessage: getErrorMessage(error, "咨询线索提交失败"),
      });
    } finally {
      this.setData({ submitting: false });
    }
  },
});
