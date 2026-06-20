import { Resend } from "resend";
import dotenv from "dotenv";

dotenv.config();

const resend = new Resend(process.env.RESEND_API_KEY);

export async function sendReplyNotification(prospect, replyText) {
  try {
    await resend.emails.send({
      from: "onboarding@resend.dev",
      to: process.env.NOTIFICATION_EMAIL,
      subject: `🚨 Nouvelle réponse LinkedIn - ${prospect.name}`,
      html: `
        <h2>Nouvelle réponse LinkedIn</h2>

        <p><strong>Prospect :</strong> ${prospect.name}</p>
        <p><strong>LinkedIn :</strong> ${prospect.linkedin_url}</p>

        <hr>

        <p><strong>Réponse :</strong></p>

        <pre>${replyText}</pre>
      `,
    });

    console.log("✅ Reply notification sent");
  } catch (error) {
    console.log("EMAIL ERROR:", error);
  }
}