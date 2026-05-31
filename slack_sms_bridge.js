// A basic Node.js Express server bridging Slack and SMS via Twilio
// Prerequisites: npm install express body-parser @slack/web-api twilio dotenv

require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const { WebClient } = require('@slack/web-api');
const twilio = require('twilio');

const app = express();
const port = process.env.PORT || 3000;

// Initialize APIs using environment variables
const slackClient = new WebClient(process.env.SLACK_BOT_TOKEN);
const twilioClient = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

// Configure these variables
const SLACK_CHANNEL_ID = process.env.SLACK_CHANNEL_ID; 
const TWILIO_PHONE_NUMBER = process.env.TWILIO_PHONE_NUMBER;

// A map of phone numbers to names so you know who is texting back
const nonSlackMembers = {
    '+12345678901': 'Alice',
    '+19876543210': 'Bob'
};

// Middleware to parse incoming requests
// Slack sends JSON, Twilio sends URL-encoded form data
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// =====================================================================
// ROUTE 1: SLACK -> SMS (Listen for Slack messages and text them)
// =====================================================================
app.post('/slack/events', async (req, res) => {
    const { type, challenge, event } = req.body;

    // 1. Slack URL Verification (required when setting up the app)
    if (type === 'url_verification') {
        return res.status(200).send(challenge);
    }

    // 2. Handle new messages in the channel
    if (event && event.type === 'message') {
        // IGNORE bot messages to prevent infinite loops!
        if (event.bot_id || event.subtype === 'bot_message') {
            return res.status(200).send('Ignored bot message');
        }

        // Only listen to the specific channel
        if (event.channel === SLACK_CHANNEL_ID) {
            try {
                // Fetch user info to get the real name of the sender
                const userInfo = await slackClient.users.info({ user: event.user });
                const senderName = userInfo.user.real_name;
                const messageText = `[Slack - ${senderName}]: ${event.text}`;

                // Send an SMS to each non-Slack member
                const smsPromises = Object.keys(nonSlackMembers).map(phoneNumber => {
                    return twilioClient.messages.create({
                        body: messageText,
                        from: TWILIO_PHONE_NUMBER,
                        to: phoneNumber
                    });
                });

                await Promise.all(smsPromises);
                console.log('Successfully forwarded Slack message to SMS members.');
            } catch (error) {
                console.error('Error forwarding Slack message:', error);
            }
        }
    }

    // Always respond 200 OK back to Slack immediately
    res.status(200).send('OK');
});

// =====================================================================
// ROUTE 2: SMS -> SLACK (Listen for texts and post them to Slack)
// =====================================================================
app.post('/twilio/events', async (req, res) => {
    const incomingPhoneNumber = req.body.From;
    const incomingMessage = req.body.Body;

    // Identify the sender (or use their phone number if unknown)
    const senderName = nonSlackMembers[incomingPhoneNumber] || incomingPhoneNumber;

    try {
        // 1. Post the message to the Slack channel
        await slackClient.chat.postMessage({
            channel: SLACK_CHANNEL_ID,
            text: `*SMS from ${senderName}:* ${incomingMessage}`
        });

        console.log(`Successfully forwarded SMS from ${senderName} to Slack.`);
        
        // 2. Forward the SMS to the OTHER non-Slack members
        const smsPromises = [];
        for (const phoneNumber in nonSlackMembers) {
            // Don't send the text back to the person who just sent it!
            if (phoneNumber !== incomingPhoneNumber) {
                smsPromises.push(
                    twilioClient.messages.create({
                        body: `[SMS - ${senderName}]: ${incomingMessage}`,
                        from: TWILIO_PHONE_NUMBER,
                        to: phoneNumber
                    })
                );
            }
        }
        await Promise.all(smsPromises);
        
        // Respond to Twilio with an empty TwiML (means "no auto-reply needed")
        res.type('text/xml');
        res.send('<Response></Response>');
    } catch (error) {
        console.error('Error forwarding SMS:', error);
        res.status(500).send('Error');
    }
});

// Start the server
app.listen(port, () => {
    console.log(`Slack-SMS Bridge listening on port ${port}`);
});