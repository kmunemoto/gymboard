import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import i18n from "@/lib/i18n";
import { measurementColumns, type MeasurementValues } from "@/lib/measurementInput";

export interface Measurement {
  id: string;
  user_id: string;
  measured_date: string;
  weight: number | null;
  body_fat: number | null;
  /** 筋肉量（kg）・基礎代謝（kcal）。2026-12-14 に足した（それより前の行は null） */
  muscle_mass?: number | null;
  basal_metabolism?: number | null;
}

export function useMeasurements(userId: string | undefined) {
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchMeasurements = useCallback(async () => {
    if (!userId) return;
    const { data } = await supabase
      .from("user_measurements")
      .select("*")
      .eq("user_id", userId)
      .order("measured_date", { ascending: true });
    if (data) setMeasurements(data as Measurement[]);
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    fetchMeasurements();
  }, [fetchMeasurements]);

  const saveMeasurement = useCallback(
    async (date: string, values: MeasurementValues) => {
      if (!userId) return false;
      // 入力があった値だけを送る（空欄で同じ日の他の値を消さない。src/lib/measurementInput.ts）
      const cols = measurementColumns(values);
      if (Object.keys(cols).length === 0) {
        toast.error(i18n.t("hooks.enterWeightOrFat"));
        return false;
      }

      const existing = measurements.find(
        (m) => m.measured_date === date
      );

      if (existing) {
        const { error } = await supabase
          .from("user_measurements")
          .update(cols)
          .eq("id", existing.id);
        if (error) {
          toast.error(i18n.t("hooks.updateFailed"));
          return false;
        }
      } else {
        const { fetchMyTenantId, withTenant } = await import("@/lib/tenantHelper");
        const tenantId = await fetchMyTenantId();
        const { error } = await supabase
          .from("user_measurements")
          .insert(withTenant({ user_id: userId, measured_date: date, ...cols }, tenantId) as any);
        if (error) {
          toast.error(i18n.t("hooks.saveFailed"));
          return false;
        }
      }

      await fetchMeasurements();
      toast.success(i18n.t("hooks.measurementSaved"));
      return true;
    },
    [userId, measurements, fetchMeasurements]
  );

  const deleteMeasurement = useCallback(
    async (id: string) => {
      const { error } = await supabase
        .from("user_measurements")
        .delete()
        .eq("id", id);
      if (error) {
        toast.error(i18n.t("hooks.deleteFailed"));
        return false;
      }
      await fetchMeasurements();
      toast.success(i18n.t("hooks.measurementDeleted"));
      return true;
    },
    [fetchMeasurements]
  );

  const chartData = measurements
    .filter((m) => m.weight != null || m.body_fat != null)
    .map((m) => {
      // measured_date is yyyy-MM-dd (JST calendar day)
      const d = new Date(m.measured_date + "T00:00:00+09:00");
      return {
        date: `${d.getMonth() + 1}/${d.getDate()}`,
        weight: m.weight,
        bodyFat: m.body_fat,
      };
    });

  const latest = measurements.length > 0 ? measurements[measurements.length - 1] : null;

  return { measurements, loading, saveMeasurement, deleteMeasurement, chartData, latest, refetch: fetchMeasurements };
}
